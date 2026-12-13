import { encodeVideoFirstFrame } from "./video-first-frame.js";
import {
  createVideoFetch,
  isVideoTaskId,
  parseVideoHttpsUrl,
  readVideoReceiptId,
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

const COMMON_H3_LIMITS = {
  operations: ["text-to-video", "first-frame-to-video"],
  durationSeconds: { min: 4, max: 15, default: 5 },
  aspectRatios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"],
  defaultAspectRatio: "16:9",
  resolution: "768P",
  maxPromptCharacters: 7_000,
  firstFrame: {
    mediaType: "image/png",
    maxBytes: 24 * 1024 * 1024, // 与项目素材上限一致。
    minDimension: 256,
    maxDimension: 5760,
    aspectRatio: { min: 0.4, max: 2.5 },
  },
} satisfies Omit<VideoModelDescription, "modelId" | "name" | "resolutions">;

const STANDARD_RESOLUTIONS: readonly VideoResolution[] = ["480P", "768P"];
const FLAGSHIP_RESOLUTIONS: readonly VideoResolution[] = ["480P", "768P", "2K"];

/** MiniMax H3 三个官方旗舰变体；规格来自 V2 视频生成 API 文档。 */
const PRESETS: readonly VideoModelDescription[] = [
  {
    ...COMMON_H3_LIMITS,
    modelId: "MiniMax-H3",
    name: "MiniMax H3",
    resolutions: FLAGSHIP_RESOLUTIONS,
  },
  {
    ...COMMON_H3_LIMITS,
    modelId: "MiniMax-H3-Highspeed",
    name: "MiniMax H3 Highspeed",
    resolutions: STANDARD_RESOLUTIONS,
  },
  {
    ...COMMON_H3_LIMITS,
    modelId: "MiniMax-H3-Lite",
    name: "MiniMax H3 Lite",
    resolutions: STANDARD_RESOLUTIONS,
  },
];

/** MiniMax 官方成片 CDN，也适用于透传结果链接的网关。 */
export const MINIMAX_H3_VIDEO_RESULT_ORIGINS: ReadonlySet<string> = new Set([
  "https://video-product.cdn.minimax.io",
  "https://cdn.hailuoai.com",
  "https://filecdn.minimax.chat",
]);

function describeModel(profileId: string): VideoModelDescription | undefined {
  return PRESETS.find((preset) => preset.modelId === profileId);
}

/** MiniMax H3 V2 的文生视频与单 PNG 首帧请求，以及原任务查询协议。 */
export const miniMaxH3VideoAdapter: VideoProviderAdapter = {
  presets: PRESETS,
  describeModel,
  prepareRequest(input) {
    const preset = describeModel(input.profileId ?? input.modelId);
    if (!preset || input.format !== "minimax-h3" || input.size !== undefined)
      throw new VideoProviderError("INVALID_REQUEST");
    const text = input.prompt.trim();
    const duration = input.durationSeconds;
    const resolution = input.resolution ?? preset.resolution;
    const allowedResolutions = preset.resolutions ?? [preset.resolution];
    if (
      !input.modelId.trim() ||
      input.modelId.length > 200 ||
      !preset.operations.includes(input.operation) ||
      !text ||
      (preset.maxPromptCharacters !== undefined && [...text].length > preset.maxPromptCharacters) ||
      !Number.isInteger(duration) ||
      duration < preset.durationSeconds.min ||
      duration > preset.durationSeconds.max ||
      !allowedResolutions.includes(resolution) ||
      input.seed !== undefined
    )
      throw new VideoProviderError("INVALID_REQUEST");

    const prompt = { type: "text", text };
    const common = { model: input.modelId, duration, resolution };
    if (input.operation === "text-to-video") {
      const ratio = input.aspectRatio ?? preset.defaultAspectRatio;
      if (!preset.aspectRatios.includes(ratio)) throw new VideoProviderError("INVALID_REQUEST");
      return { kind: "json", body: JSON.stringify({ ...common, ratio, content: [prompt] }) };
    }
    const limits = preset.firstFrame;
    if (!limits) throw new VideoProviderError("INVALID_REQUEST");
    return {
      kind: "json",
      body: JSON.stringify({
        ...common,
        ratio: "adaptive",
        content: [
          prompt,
          {
            type: "image_url",
            image_url: { url: encodeVideoFirstFrame(input.firstFrame, limits).dataUrl },
            role: "first_frame",
          },
        ],
      }),
    };
  },
  resolveEndpoint: miniMaxH3CreateEndpoint,
  createClient: createMiniMaxH3VideoClient,
};

/** 创建与查询共享用户填写的 API 根路径（保留版本和代理前缀）。 */
function miniMaxH3CreateEndpoint(baseURL: string): string {
  return resolveVideoCreateEndpoint(baseURL, "/video_generation").href;
}

/** 通过原任务 ID 查询，下载限定为配置的 API 同源或 MiniMax 官方成片 CDN。 */
function createMiniMaxH3VideoClient(connection: VideoProviderConnection): VideoProviderClient {
  const endpoint = miniMaxH3CreateEndpoint(connection.baseURL);
  const { origin } = new URL(endpoint);
  if (!connection.apiKey.trim() || /[\r\n]/u.test(connection.apiKey))
    throw new VideoProviderError("INVALID_REQUEST");
  const apiHeaders = { Authorization: `Bearer ${connection.apiKey}`, Accept: "application/json" };
  const send = createVideoFetch();

  return {
    endpoint,
    pollIntervalMs: 10_000,
    async submit(request, signal) {
      if (request.kind !== "json") throw new VideoProviderError("INVALID_REQUEST");
      const response = await send(
        endpoint,
        {
          method: "POST",
          headers: { ...apiHeaders, "Content-Type": "application/json" },
          body: request.body,
          signal: signal ?? null,
        },
        120_000,
      );
      return { id: await readVideoReceiptId(response, "task_id") };
    },
    async retrieve(modelId, handle, signal) {
      const profileId = connection.profileId ?? modelId;
      if (!describeModel(profileId) || !isVideoTaskId(handle.id))
        throw new VideoProviderError("INVALID_REQUEST");
      const url = new URL(`query/video_generation/${handle.id}`, endpoint);
      const job = await readVideoResponseObject(
        await send(url, { headers: apiHeaders, signal: signal ?? null }, 30_000),
      );
      // 同时兼容默认的 task 嵌套格式与 flat 平铺格式。
      const task = videoResponseObject(job["task"]) ?? job;
      // 代理可回显请求 ID，也可返回上游的内置模型 ID。
      if (task["id"] !== handle.id || (task["model"] !== modelId && task["model"] !== profileId))
        throw new VideoProviderError("INVALID_RESPONSE");
      return observeTask(task);
    },
    async download({ url }, maxBytes, signal) {
      if (!url) throw new VideoProviderError("INVALID_RESPONSE");
      const address = parseVideoHttpsUrl(url, "INVALID_RESPONSE");
      if (address.origin !== origin && !MINIMAX_H3_VIDEO_RESULT_ORIGINS.has(address.origin))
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

/** V2 查询提供状态与临时下载地址，进度百分比由画布留空。 */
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
