import { encodeVideoFirstFrame } from "./video-first-frame.js";
import {
  createVideoFetch,
  isVideoTaskId,
  parseVideoHttpsUrl,
  readVideoResponseBytes,
  readVideoResponseObject,
  resolveVideoCreateEndpoint,
  VideoProviderError,
} from "./video-transport.js";
import type {
  VideoModelDescription,
  VideoProviderAdapter,
  VideoProviderClient,
  VideoProviderConnection,
  VideoTaskObservation,
} from "./video-provider-types.js";

const FLASH: VideoModelDescription = {
  modelId: "agnes-video-2.5-flash",
  name: "Agnes Video 2.5 Flash",
  operations: ["text-to-video", "first-frame-to-video"],
  durationSeconds: { min: 4, max: 12, default: 5 },
  aspectRatios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"],
  defaultAspectRatio: "16:9",
  resolution: "720P",
  // 本地限制采用公开图片规格中的上限。首发只开放实测的 PNG 首帧。
  firstFrame: {
    mediaType: "image/png",
    maxBytes: 14_999_999,
    minDimension: 256,
    maxDimension: 5760,
  },
};
const RESULT_ORIGINS = new Set([
  "https://platform-outputs.agnes-ai.space",
  "https://apihub.agnes-ai.com",
]);
const ERROR_JSON_LIMIT = 64 * 1024;

/** Agnes Flash 的能力、创建 JSON 和异步任务协议。 */
export const agnesVideoAdapter: VideoProviderAdapter = {
  presets: [FLASH],
  describeModel: (modelId) => (modelId === FLASH.modelId ? FLASH : undefined),
  prepareRequest(input) {
    const duration = input.durationSeconds ?? FLASH.durationSeconds.default;
    if (
      (input.profileId ?? input.modelId) !== FLASH.modelId ||
      !input.modelId.trim() ||
      input.modelId.length > 200 ||
      !FLASH.operations.includes(input.operation) ||
      !input.prompt.trim() ||
      input.prompt.length > 32_000 ||
      (input.resolution !== undefined && input.resolution !== FLASH.resolution) ||
      !Number.isInteger(duration) ||
      duration < FLASH.durationSeconds.min ||
      duration > FLASH.durationSeconds.max ||
      (input.seed !== undefined && !Number.isSafeInteger(input.seed))
    )
      throw new VideoProviderError("INVALID_REQUEST");
    const common = {
      model: input.modelId,
      prompt: input.prompt,
      seconds: String(duration),
      size: FLASH.resolution,
      n: 1,
      seed: input.seed,
    };
    if (input.operation === "text-to-video") {
      const ratio = input.aspectRatio ?? FLASH.defaultAspectRatio;
      if (!FLASH.aspectRatios.includes(ratio)) throw new VideoProviderError("INVALID_REQUEST");
      return JSON.stringify({ ...common, mode: "text", aspect_ratio: ratio });
    }
    const limits = FLASH.firstFrame;
    if (!limits) throw new VideoProviderError("INVALID_REQUEST");
    // 实测 keyframe 由图片决定画幅，显式 aspect_ratio 会被拒绝。
    return JSON.stringify({
      ...common,
      mode: "keyframe",
      first_frame: encodeVideoFirstFrame(input.firstFrame, limits).dataUrl,
    });
  },
  resolveEndpoint: agnesCreateEndpoint,
  createClient: createAgnesVideoClient,
};

/** 创建在配置的 API 根路径下，查询使用 Agnes 的同源根路径。 */
function agnesCreateEndpoint(baseURL: string): string {
  return resolveVideoCreateEndpoint(baseURL, "/videos").href;
}

/** 查询沿用请求中的模型 ID，下载限定为配置的 API 来源或 Agnes 官方结果域。 */
function createAgnesVideoClient(connection: VideoProviderConnection): VideoProviderClient {
  const endpoint = agnesCreateEndpoint(connection.baseURL);
  const { origin } = new URL(endpoint);
  if (!connection.apiKey.trim() || /[\r\n]/u.test(connection.apiKey))
    throw new VideoProviderError("INVALID_REQUEST");
  const apiHeaders = { Authorization: `Bearer ${connection.apiKey}`, Accept: "application/json" };
  const send = createVideoFetch();

  return {
    endpoint,
    pollIntervalMs: 2_000,
    async submit(body, signal) {
      const job = await readVideoResponseObject(
        await send(
          endpoint,
          {
            method: "POST",
            headers: { ...apiHeaders, "Content-Type": "application/json" },
            body,
            signal: signal ?? null,
          },
          120_000,
          isAgnesQueueFull,
        ),
      );
      const id = job["video_id"];
      const taskId = job["task_id"] ?? job["id"];
      if (!isVideoTaskId(id)) throw new VideoProviderError("INVALID_RESPONSE");
      return { id, ...(isVideoTaskId(taskId) ? { taskId } : {}) };
    },
    async retrieve(modelId, handle, signal) {
      if ((connection.profileId ?? modelId) !== FLASH.modelId || !isVideoTaskId(handle.id))
        throw new VideoProviderError("INVALID_REQUEST");
      const url = new URL("/agnesapi", endpoint);
      url.searchParams.set("video_id", handle.id);
      url.searchParams.set("model_name", modelId);
      const job = await readVideoResponseObject(
        await send(url, { headers: apiHeaders, signal: signal ?? null }, 30_000),
      );
      const videoId = job["video_id"];
      const taskId = job["task_id"] ?? job["id"];
      if (
        (videoId !== undefined && videoId !== null && videoId !== handle.id) ||
        (handle.taskId !== undefined &&
          taskId !== undefined &&
          taskId !== null &&
          taskId !== handle.taskId)
      )
        throw new VideoProviderError("INVALID_RESPONSE");
      return observeJob(job);
    },
    async download(url, maxBytes, signal) {
      const address = parseVideoHttpsUrl(url, "INVALID_RESPONSE");
      if (address.origin !== origin && !RESULT_ORIGINS.has(address.origin))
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

/** 仅对 HTTP 503 做有界 JSON 解析，精确匹配上游在入队前明确拒绝的排队满错误码。 */
async function isAgnesQueueFull(response: Response): Promise<boolean> {
  if (response.status !== 503) return false;
  try {
    const value = await readVideoResponseObject(response, ERROR_JSON_LIMIT);
    return value["code"] === "video_queue_full";
  } catch {
    return false;
  }
}

/** 状态和进度均取顶层公开字段，实测还会先返回 pending。 */
function observeJob(job: Record<string, unknown>): VideoTaskObservation {
  const raw = job["progress"];
  const progress =
    typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : null;
  switch (job["status"]) {
    case "pending":
    case "queued":
      return { status: "queued", progress };
    case "in_progress":
      return { status: "running", progress };
    case "failed":
      return { status: "failed", progress };
    case "completed":
      return {
        status: "succeeded",
        progress,
        downloadUrl: typeof job["url"] === "string" ? job["url"] : null,
      };
    default:
      throw new VideoProviderError("INVALID_RESPONSE");
  }
}
