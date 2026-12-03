import { encodeVideoFirstFrame } from "./video-first-frame.js";
import {
  createVideoFetch,
  isVideoTaskId,
  parseVideoHttpsUrl,
  readVideoResponseBytes,
  readVideoResponseObject,
  resolveVideoCreateEndpoint,
  videoResponseObject,
  VideoProviderError,
} from "./video-transport.js";
import type {
  VideoModelDescription,
  VideoProviderAdapter,
  VideoProviderClient,
  VideoProviderConnection,
  VideoResolution,
  VideoTaskObservation,
} from "./video-provider-types.js";

const RESOLUTIONS: readonly VideoResolution[] = ["480P", "768P", "2K"];
const H3 = {
  modelId: "MiniMax-H3",
  name: "MiniMax H3",
  operations: ["text-to-video", "first-frame-to-video"],
  durationSeconds: { min: 4, max: 15, default: 5 },
  aspectRatios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"],
  defaultAspectRatio: "16:9",
  resolution: "768P",
  resolutions: RESOLUTIONS,
  maxPromptCharacters: 7_000,
  firstFrame: {
    mediaType: "image/png",
    maxBytes: 24 * 1024 * 1024, // 与项目素材上限一致。
    minDimension: 256,
    maxDimension: 5760,
    aspectRatio: { min: 0.4, max: 2.5 },
  },
} satisfies VideoModelDescription;

/** MiniMax 文档列出的成片 CDN，也适用于转发这些结果的网关。 */
export const MINIMAX_VIDEO_RESULT_ORIGINS: ReadonlySet<string> = new Set([
  "https://video-product.cdn.minimax.io",
  "https://cdn.hailuoai.com",
  "https://filecdn.minimax.chat",
]);

/** MiniMax H3 v2 的文生与单 PNG 首帧请求，以及原任务查询协议。 */
export const miniMaxVideoAdapter: VideoProviderAdapter = {
  presets: [H3],
  describeModel: (modelId) => (modelId === H3.modelId ? H3 : undefined),
  prepareRequest(input) {
    const text = input.prompt.trim();
    const duration = input.durationSeconds ?? H3.durationSeconds.default;
    const resolution = input.resolution ?? H3.resolution;
    if (
      (input.profileId ?? input.modelId) !== H3.modelId ||
      !input.modelId.trim() ||
      input.modelId.length > 200 ||
      !H3.operations.includes(input.operation) ||
      !text ||
      [...text].length > H3.maxPromptCharacters ||
      !Number.isInteger(duration) ||
      duration < H3.durationSeconds.min ||
      duration > H3.durationSeconds.max ||
      !H3.resolutions.includes(resolution) ||
      input.seed !== undefined
    )
      throw new VideoProviderError("INVALID_REQUEST");

    const prompt = { type: "text", text };
    const common = { model: input.modelId, duration, resolution };
    if (input.operation === "text-to-video") {
      const ratio = input.aspectRatio ?? H3.defaultAspectRatio;
      if (!H3.aspectRatios.includes(ratio)) throw new VideoProviderError("INVALID_REQUEST");
      return JSON.stringify({ ...common, ratio, content: [prompt] });
    }
    return JSON.stringify({
      ...common,
      ratio: "adaptive",
      content: [
        prompt,
        {
          type: "image_url",
          image_url: { url: encodeVideoFirstFrame(input.firstFrame, H3.firstFrame).dataUrl },
          role: "first_frame",
        },
      ],
    });
  },
  resolveEndpoint: miniMaxCreateEndpoint,
  createClient: createMiniMaxVideoClient,
};

/** 创建和查询共享用户填写的 API 根路径。 */
function miniMaxCreateEndpoint(baseURL: string): string {
  return resolveVideoCreateEndpoint(baseURL, "/video_generation").href;
}

/** 通过原任务 ID 查询，下载限定为配置的 API 来源或 MiniMax 官方结果域。 */
function createMiniMaxVideoClient(connection: VideoProviderConnection): VideoProviderClient {
  const endpoint = miniMaxCreateEndpoint(connection.baseURL);
  const { origin } = new URL(endpoint);
  if (!connection.apiKey.trim() || /[\r\n]/u.test(connection.apiKey))
    throw new VideoProviderError("INVALID_REQUEST");
  const apiHeaders = { Authorization: `Bearer ${connection.apiKey}`, Accept: "application/json" };
  const send = createVideoFetch();

  return {
    endpoint,
    pollIntervalMs: 10_000,
    async submit(body, signal) {
      const response = await send(
        endpoint,
        {
          method: "POST",
          headers: { ...apiHeaders, "Content-Type": "application/json" },
          body,
          signal: signal ?? null,
        },
        120_000,
      );
      return { id: await readMiniMaxTaskId(response, connection.apiKey) };
    },
    async retrieve(modelId, handle, signal) {
      const profileId = connection.profileId ?? modelId;
      if (profileId !== H3.modelId || !isVideoTaskId(handle.id))
        throw new VideoProviderError("INVALID_REQUEST");
      const url = new URL(`query/video_generation/${handle.id}`, endpoint);
      const job = await readVideoResponseObject(
        await send(url, { headers: apiHeaders, signal: signal ?? null }, 30_000),
      );
      const task = videoResponseObject(job["task"]);
      // 代理可回显请求 ID，也可返回上游的内置模型 ID。
      if (task?.["id"] !== handle.id || (task["model"] !== modelId && task["model"] !== profileId))
        throw new VideoProviderError("INVALID_RESPONSE");
      return observeTask(task);
    },
    async download(url, maxBytes, signal) {
      const address = parseVideoHttpsUrl(url, "INVALID_RESPONSE");
      if (address.origin !== origin && !MINIMAX_VIDEO_RESULT_ORIGINS.has(address.origin))
        throw new VideoProviderError("INVALID_RESPONSE");
      return readVideoResponseBytes(
        await send(
          address,
          {
            headers: { Accept: "video/mp4, application/octet-stream" },
            signal: signal ?? null,
          },
          120_000,
        ),
        maxBytes,
      );
    },
  };
}

/** 只读一次创建回执，解析失败时保留 HTTP 状态和去除连接凭证的正文。 */
async function readMiniMaxTaskId(response: Response, apiKey: string): Promise<string> {
  let body = "";
  try {
    body = (await readVideoResponseBytes(response, 1024 * 1024)).toString("utf8");
    const taskId = videoResponseObject(JSON.parse(body))?.["task_id"];
    if (isVideoTaskId(taskId)) return taskId;
  } catch (error) {
    if (
      !(error instanceof SyntaxError) &&
      !(error instanceof VideoProviderError && error.code === "INVALID_RESPONSE")
    )
      throw error;
  }
  throw new VideoProviderError(
    "INVALID_RESPONSE",
    response.status,
    undefined,
    body.replaceAll(apiKey.trim(), "<redacted>"),
  );
}

/** v2 查询提供状态与临时下载地址，进度百分比由画布留空。 */
function observeTask(task: Record<string, unknown>): VideoTaskObservation {
  switch (task["status"]) {
    case "queued":
      return { status: "queued", progress: null };
    case "running":
      return { status: "running", progress: null };
    case "failed":
    case "cancelled":
      return { status: "failed", progress: null };
    case "succeeded": {
      const url = videoResponseObject(task["content"])?.["url"];
      return {
        status: "succeeded",
        progress: null,
        downloadUrl: typeof url === "string" ? url : null,
      };
    }
    default:
      throw new VideoProviderError("INVALID_RESPONSE");
  }
}
