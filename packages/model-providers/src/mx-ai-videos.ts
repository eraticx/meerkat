import type { Buffer } from "node:buffer";

import { MINIMAX_VIDEO_RESULT_ORIGINS } from "./minimax-videos.js";
import { encodeVideoFirstFrame } from "./video-first-frame.js";
import type {
  VideoModelDescription,
  VideoProviderAdapter,
  VideoProviderClient,
  VideoProviderConnection,
  VideoTaskObservation,
} from "./video-provider-types.js";
import {
  createVideoFetch,
  isVideoTaskId,
  parseVideoHttpsUrl,
  readVideoResponseBytes,
  readVideoResponseObject,
  resolveVideoCreateEndpoint,
  VideoProviderError,
} from "./video-transport.js";

const h3Limits = {
  operations: ["text-to-video", "first-frame-to-video"],
  durationSeconds: { min: 4, max: 15, default: 5 },
  aspectRatios: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"],
  defaultAspectRatio: "16:9",
  maxPromptCharacters: 7_000,
  firstFrame: {
    mediaType: "image/png",
    maxBytes: 24 * 1024 * 1024,
    minDimension: 256,
    maxDimension: 5760,
    aspectRatio: { min: 0.4, max: 2.5 },
  },
} satisfies Omit<VideoModelDescription, "modelId" | "name" | "resolution">;

const presets = [
  { ...h3Limits, modelId: "Minimax H3", name: "MiniMax H3 · 1080P", resolution: "1080P" },
  { ...h3Limits, modelId: "Minimax H3-768p", name: "MiniMax H3 · 768P", resolution: "768P" },
] satisfies readonly VideoModelDescription[];
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_DOWNLOAD_REDIRECTS = 3;

function describeModel(modelId: string): VideoModelDescription | undefined {
  return presets.find((preset) => preset.modelId === modelId);
}

/** MX-AI 的 /videos 协议与 MiniMax 原生 v2 使用不同的输入和任务路由。 */
export const mxAiVideoAdapter: VideoProviderAdapter = {
  presets,
  describeModel,
  prepareRequest(input) {
    const preset = describeModel(input.profileId ?? input.modelId);
    if (!preset) throw new VideoProviderError("INVALID_REQUEST");
    const prompt = input.prompt.trim();
    const duration = input.durationSeconds ?? preset.durationSeconds.default;
    if (
      !input.modelId.trim() ||
      input.modelId.length > 200 ||
      !preset.operations.includes(input.operation) ||
      !prompt ||
      [...prompt].length > h3Limits.maxPromptCharacters ||
      !Number.isInteger(duration) ||
      duration < preset.durationSeconds.min ||
      duration > preset.durationSeconds.max ||
      (input.resolution !== undefined && input.resolution !== preset.resolution) ||
      input.seed !== undefined
    )
      throw new VideoProviderError("INVALID_REQUEST");
    const body = {
      model: input.modelId,
      prompt,
      duration,
      resolution: preset.resolution.toLowerCase(),
    };
    if (input.operation === "text-to-video") {
      const ratio = input.aspectRatio ?? preset.defaultAspectRatio;
      if (!preset.aspectRatios.includes(ratio)) throw new VideoProviderError("INVALID_REQUEST");
      return JSON.stringify({ ...body, aspect_ratio: ratio });
    }
    // 宽高供网关推导画幅，分辨率仍使用该模型的固定档位。
    const { dataUrl, width, height } = encodeVideoFirstFrame(input.firstFrame, h3Limits.firstFrame);
    return JSON.stringify({ ...body, input_reference: dataUrl, width, height });
  },
  resolveEndpoint: (baseURL) => resolveVideoCreateEndpoint(baseURL, "/videos").href,
  createClient: createMxAiVideoClient,
};

/** 创建、查询和内容路由共用规范化的 API 地址。只对这些路由使用中转凭证。 */
function createMxAiVideoClient(connection: VideoProviderConnection): VideoProviderClient {
  const endpoint = resolveVideoCreateEndpoint(connection.baseURL, "/videos");
  if (!connection.apiKey.trim() || /[\r\n]/u.test(connection.apiKey))
    throw new VideoProviderError("INVALID_REQUEST");
  const authorization = `Bearer ${connection.apiKey}`;
  const headers = { Authorization: authorization, Accept: "application/json" };
  const send = createVideoFetch();

  return {
    endpoint: endpoint.href,
    pollIntervalMs: 10_000,
    async submit(body, signal) {
      const job = await readVideoResponseObject(
        await send(
          endpoint,
          {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body,
            signal: signal ?? null,
          },
          120_000,
        ),
      );
      return { id: readTaskId(job) };
    },
    async retrieve(modelId, handle, signal) {
      if (!describeModel(connection.profileId ?? modelId) || !isVideoTaskId(handle.id))
        throw new VideoProviderError("INVALID_REQUEST");
      const taskUrl = `${endpoint.href}/${handle.id}`;
      const job = await readVideoResponseObject(
        await send(taskUrl, { headers, signal: signal ?? null }, 30_000),
      );
      if (readTaskId(job) !== handle.id) throw new VideoProviderError("INVALID_RESPONSE");
      return observeTask(job, `${taskUrl}/content`);
    },
    download(url, maxBytes, signal) {
      return downloadTaskVideo(send, endpoint, url, authorization, maxBytes, signal);
    },
  };
}

function readTaskId(job: Record<string, unknown>): string {
  const id = job["task_id"] ?? job["id"];
  if (!isVideoTaskId(id)) throw new VideoProviderError("INVALID_RESPONSE");
  return id;
}

/** 根据查询响应确认任务阶段。成功时交给 Backend 的地址由原任务 ID 派生。 */
function observeTask(job: Record<string, unknown>, downloadUrl: string): VideoTaskObservation {
  const raw = job["progress"];
  const progress =
    typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : null;
  switch (job["status"]) {
    case "queued":
    case "pending":
      return { status: "queued", progress };
    case "running":
    case "in_progress":
      return { status: "running", progress };
    case "failed":
    case "cancelled":
      return { status: "failed", progress };
    case "completed":
    case "succeeded":
      return { status: "succeeded", progress, downloadUrl };
    default:
      throw new VideoProviderError("INVALID_RESPONSE");
  }
}

/** 内容路由首次请求带鉴权，后续重定向限定在同源及已知 CDN。 */
async function downloadTaskVideo(
  send: ReturnType<typeof createVideoFetch>,
  endpoint: URL,
  url: string,
  authorization: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  let address = parseVideoHttpsUrl(url, "INVALID_RESPONSE");
  const prefix = `${endpoint.pathname}/`;
  const suffix = "/content";
  if (
    address.origin !== endpoint.origin ||
    address.search ||
    !address.pathname.startsWith(prefix) ||
    !address.pathname.endsWith(suffix) ||
    !isVideoTaskId(address.pathname.slice(prefix.length, -suffix.length))
  )
    throw new VideoProviderError("INVALID_RESPONSE");

  const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const downloadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let redirects = 0; redirects <= MAX_DOWNLOAD_REDIRECTS; redirects++) {
    const response = await send(
      address,
      {
        headers: {
          Accept: "video/mp4, application/octet-stream",
          ...(redirects === 0 ? { Authorization: authorization } : {}),
        },
        redirect: "manual",
        signal: downloadSignal,
      },
      DOWNLOAD_TIMEOUT_MS,
    );
    if (response.ok) return readVideoResponseBytes(response, maxBytes);
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    if (!location || redirects === MAX_DOWNLOAD_REDIRECTS) break;
    address = parseVideoHttpsUrl(location, "INVALID_RESPONSE", address);
    if (address.origin !== endpoint.origin && !MINIMAX_VIDEO_RESULT_ORIGINS.has(address.origin))
      break;
  }
  throw new VideoProviderError("INVALID_RESPONSE");
}
