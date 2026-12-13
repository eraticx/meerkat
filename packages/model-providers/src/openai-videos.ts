import { readVideoFirstFrameSize } from "./video-first-frame.js";
import {
  createVideoFetch,
  fetchVideoResultBytes,
  isVideoTaskId,
  parseVideoHttpsUrl,
  readVideoReceiptId,
  readVideoResponseObject,
  resolveVideoCreateEndpoint,
  videoResponseObject,
  VideoProviderError,
} from "./video-transport.js";
import type {
  VideoFirstFrameLimits,
  VideoPreparedRequest,
  VideoProviderAdapter,
  VideoProviderClient,
  VideoProviderConnection,
  VideoTaskObservation,
} from "./video-provider-types.js";

/** 输出选项来自模型配置，PNG 读取仍受本地素材限制。 */
const FIRST_FRAME: VideoFirstFrameLimits = {
  mediaType: "image/png",
  maxBytes: 24 * 1024 * 1024,
  minDimension: 256,
  maxDimension: 5760,
  aspectRatio: { min: 0.4, max: 2.5 },
};

/** 归一化中转站常见的状态取值；未识别的状态视为回执无效。 */
const STATUS_ALIASES = new Map<string, "queued" | "running" | "succeeded" | "failed">([
  ["queued", "queued"],
  ["pending", "queued"],
  ["submitted", "queued"],
  ["waiting", "queued"],
  ["in_progress", "running"],
  ["processing", "running"],
  ["running", "running"],
  ["generating", "running"],
  ["completed", "succeeded"],
  ["succeeded", "succeeded"],
  ["success", "succeeded"],
  ["done", "succeeded"],
  ["failed", "failed"],
  ["error", "failed"],
  ["cancelled", "failed"],
  ["canceled", "failed"],
  ["expired", "failed"],
  ["rejected", "failed"],
]);

/**
 * OpenAI Videos（`POST /videos`）兼容适配器。
 * 文生视频发送 JSON；首帧模式按官方约定使用 multipart 上传 `input_reference`。
 */
export const openAIVideosAdapter: VideoProviderAdapter = {
  presets: [],
  firstFrame: FIRST_FRAME,
  describeModel: () => undefined,
  prepareRequest(input) {
    const { modelId: model, durationSeconds: duration, size, resolution, aspectRatio } = input;
    const prompt = input.prompt.trim();
    if (
      !model.trim() ||
      model.length > 200 ||
      !prompt ||
      !Number.isInteger(duration) ||
      duration < 1 ||
      duration > 30 ||
      input.seed !== undefined ||
      input.profileId !== undefined
    )
      throw new VideoProviderError("INVALID_REQUEST");

    // 一次创建只使用一种字段格式。JSON 保留数字类型，multipart 使用普通文本字段。
    let fields: Record<string, string | number>;
    if (
      input.format === "seconds-size" &&
      size &&
      /^\d{3,4}x\d{3,4}$/u.test(size) &&
      !resolution &&
      !aspectRatio
    ) {
      fields = { model, prompt, seconds: String(duration), size };
    } else if (input.format === "duration-resolution" && resolution && aspectRatio && !size) {
      fields = {
        model,
        prompt,
        duration,
        resolution: resolution.toLowerCase(),
        aspect_ratio: aspectRatio,
      };
    } else throw new VideoProviderError("INVALID_REQUEST");

    if (input.operation === "text-to-video") return { kind: "json", body: JSON.stringify(fields) };
    const { width, height } = readVideoFirstFrameSize(input.firstFrame, FIRST_FRAME);
    if (size && size !== `${width}x${height}`) throw new VideoProviderError("INVALID_REQUEST");
    return {
      kind: "multipart",
      fields: Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, String(value)]),
      ),
      reference: {
        fileName: "first-frame.png",
        mediaType: FIRST_FRAME.mediaType,
        data: input.firstFrame,
      },
    };
  },
  resolveEndpoint: openAIVideosCreateEndpoint,
  createClient: createOpenAIVideosClient,
};

/** 创建、查询与下载共享用户填写的 API 根路径（保留版本和代理前缀）。 */
function openAIVideosCreateEndpoint(baseURL: string): string {
  return resolveVideoCreateEndpoint(baseURL, "/videos").href;
}

/** 通过原任务 ID 查询；结果优先使用上游直链，否则读取官方 `/content` 端点。 */
function createOpenAIVideosClient(connection: VideoProviderConnection): VideoProviderClient {
  const endpoint = openAIVideosCreateEndpoint(connection.baseURL);
  const { origin } = new URL(endpoint);
  if (!connection.apiKey.trim() || /[\r\n]/u.test(connection.apiKey))
    throw new VideoProviderError("INVALID_REQUEST");
  const apiHeaders = { Authorization: `Bearer ${connection.apiKey}`, Accept: "application/json" };
  const resultHeaders = { Accept: "video/mp4, application/octet-stream" };
  const base = endpoint.endsWith("/") ? endpoint : `${endpoint}/`;
  const send = createVideoFetch();

  return {
    endpoint,
    pollIntervalMs: 10_000,
    async submit(request, signal) {
      const response = await send(
        endpoint,
        request.kind === "json"
          ? {
              method: "POST",
              headers: { ...apiHeaders, "Content-Type": "application/json" },
              body: request.body,
              signal: signal ?? null,
            }
          : {
              method: "POST",
              headers: apiHeaders,
              body: toFormData(request),
              signal: signal ?? null,
            },
        120_000,
      );
      return { id: await readVideoReceiptId(response, "id") };
    },
    async retrieve(modelId, handle, signal) {
      if (!modelId.trim() || !isVideoTaskId(handle.id))
        throw new VideoProviderError("INVALID_REQUEST");
      const job = await readVideoResponseObject(
        await send(
          new URL(encodeURIComponent(handle.id), base),
          { headers: apiHeaders, signal: signal ?? null },
          30_000,
        ),
      );
      // 返回的 ID 必须与请求一致，避免把其他任务的结果绑定到本次执行。
      if (job["id"] !== handle.id) throw new VideoProviderError("INVALID_RESPONSE");
      return observeJob(job);
    },
    async download({ handle, url }, maxBytes, signal) {
      if (!isVideoTaskId(handle.id)) throw new VideoProviderError("INVALID_REQUEST");
      const target = url
        ? parseVideoHttpsUrl(url, "INVALID_RESPONSE")
        : new URL(`${encodeURIComponent(handle.id)}/content`, base);
      return fetchVideoResultBytes(send, target, {
        authorizedHeaders: { ...apiHeaders, ...resultHeaders },
        anonymousHeaders: resultHeaders,
        authorizedOrigin: origin,
        maxBytes,
        timeoutMs: 120_000,
        signal,
      });
    },
  };
}

/** 组装 multipart 正文；`input_reference` 使用官方约定的文件字段。 */
function toFormData(request: Extract<VideoPreparedRequest, { kind: "multipart" }>): FormData {
  const body = new FormData();
  for (const [key, value] of Object.entries(request.fields)) body.set(key, value);
  if (request.reference) {
    body.set(
      "input_reference",
      new Blob([new Uint8Array(request.reference.data)], { type: request.reference.mediaType }),
      request.reference.fileName,
    );
  }
  return body;
}

/** 归一化任务状态；成功时保留上游给出的直链，缺失时由客户端读取 `/content`。 */
function observeJob(job: Record<string, unknown>): VideoTaskObservation {
  const progress =
    typeof job["progress"] === "number" && Number.isFinite(job["progress"])
      ? Math.max(0, Math.min(100, job["progress"]))
      : null;
  switch (STATUS_ALIASES.get(String(job["status"]))) {
    case "queued":
      return { status: "queued", progress };
    case "running":
      return { status: "running", progress };
    case "failed":
      return { status: "failed", progress };
    case "succeeded":
      return { status: "succeeded", progress, downloadUrl: readResultUrl(job) };
    default:
      throw new VideoProviderError("INVALID_RESPONSE");
  }
}

/** 读取上游返回的 HTTPS 结果直链；地址不合法时回退到 `/content` 端点。 */
function readResultUrl(job: Record<string, unknown>): string | null {
  const candidates = [
    job["download_url"],
    job["video_url"],
    job["url"],
    videoResponseObject(job["content"])?.["url"],
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    try {
      return parseVideoHttpsUrl(candidate, "INVALID_RESPONSE").href;
    } catch {
      // 带凭证、非 HTTPS 或无法解析的地址不作为结果直链。
    }
  }
  return null;
}
