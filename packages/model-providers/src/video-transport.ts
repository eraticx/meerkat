import { Buffer } from "node:buffer";

import { createModelFetch } from "./fetch.js";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_RESULT_REDIRECTS = 4;

type VideoNetworkPhase = "request" | "response-body";

/** 回执解析失败或上游返回结构化业务错误时的原因；仅记录安全元数据，不包含原始响应正文。 */
export type VideoResponseDiagnosticReason =
  | "empty_body"
  | "non_json_content_type"
  | "invalid_json"
  | "non_object_json"
  | "missing_task_id"
  | "invalid_task_id"
  | "missing_id"
  | "invalid_id"
  | "provider_error";

export interface VideoResponseDiagnostic {
  readonly reason: VideoResponseDiagnosticReason;
  readonly contentType?: string | undefined;
  /** 上游返回的结构化错误码（如 MiniMax base_resp.status_code 或 error.type/code），不含自由文本。 */
  readonly providerErrorCode?: string | undefined;
  /** 上游 error.message 原文，仅用于执行提示，不可写入日志或 Trace。 */
  readonly providerErrorMessage?: string | undefined;
  /** JSON 对象缺少预期字段时记录的安全顶层键名（不含值）。 */
  readonly topLevelKeys?: readonly string[] | undefined;
}

/** Error.message 只保留固定错误码，避免日志携带上游提示。传输失败不代表任务未创建。 */
export class VideoProviderError extends Error {
  public constructor(
    public readonly code:
      | "INVALID_REQUEST"
      | "HTTP_ERROR"
      | "NETWORK_ERROR"
      | "INVALID_RESPONSE"
      | "RESPONSE_TOO_LARGE",
    public readonly httpStatus?: number,
    public readonly retryAfterMs?: number,
    /** 响应诊断。日志只选取结构化字段，不应记录整个对象。 */
    public readonly response?: Readonly<VideoResponseDiagnostic>,
    /** 传输失败发生的阶段及可记录的底层错误码。 */
    public readonly network?: Readonly<{ phase: VideoNetworkPhase; code: string | undefined }>,
  ) {
    super(code);
    this.name = "VideoProviderError";
  }

  /** 从传输异常提取简短诊断，收到响应时保留 HTTP 状态。 */
  public static fromNetwork(
    error: unknown,
    phase: VideoNetworkPhase,
    httpStatus?: number,
  ): VideoProviderError {
    return new VideoProviderError("NETWORK_ERROR", httpStatus, undefined, undefined, {
      phase,
      code: readTransportCode(error),
    });
  }
}

/** 发送一次有时限的视频请求。下载方可显式获取重定向响应，并自行校验下一跳。 */
export function createVideoFetch() {
  const transport = createModelFetch({ timeoutMs: 120_000 });
  return async (
    url: string | URL,
    request: RequestInit & { redirect?: "manual" },
    timeoutMs: number,
  ): Promise<Response> => {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await transport(url, {
        ...request,
        signal: request.signal ? AbortSignal.any([timeout, request.signal]) : timeout,
        redirect: request.redirect ?? "error",
      });
    } catch (error) {
      throw VideoProviderError.fromNetwork(error, "request");
    }
    if (response.ok || (request.redirect === "manual" && REDIRECT_STATUSES.has(response.status)))
      return response;
    const retryAfterMs = videoRetryAfterMs(response.headers.get("retry-after"));
    const diagnostic = await readHttpErrorDiagnostic(response);
    throw new VideoProviderError("HTTP_ERROR", response.status, retryAfterMs, diagnostic);
  };
}

/** 规范化 HTTPS 地址并拒绝 URL 中的凭证和片段。结果地址可携带签名查询参数。 */
export function parseVideoHttpsUrl(
  value: string,
  errorCode: "INVALID_REQUEST" | "INVALID_RESPONSE",
  base?: URL,
): URL {
  try {
    const url = new URL(value, base);
    if (url.protocol === "https:" && !url.username && !url.password && !url.hash) return url;
  } catch {
    // 统一返回固定错误码，避免错误携带原始地址。
  }
  throw new VideoProviderError(errorCode);
}

/**
 * 在 API 根地址后追加资源路径，兼容已填写的完整创建地址。
 * @param baseURL 用户配置的 HTTPS 地址，可含版本和代理路径。
 * @param resource 适配器使用的创建资源路径。
 * @returns 供提交和构造查询路由使用的完整创建地址。
 * @throws {VideoProviderError} 地址不符合 HTTPS 连接要求或包含查询参数时抛出。
 */
export function resolveVideoCreateEndpoint(baseURL: string, resource: `/${string}`): URL {
  const url = parseVideoHttpsUrl(baseURL, "INVALID_REQUEST");
  if (url.search) throw new VideoProviderError("INVALID_REQUEST");
  // 同一连接允许两种视频端点，填写完整创建地址时只替换末尾资源名。
  const basePath = url.pathname.replace(/\/+$/u, "").replace(/\/(?:videos|video_generation)$/u, "");
  url.pathname = `${basePath}${resource}`;
  url.search = "";
  url.hash = "";
  return url;
}

/** 校验可持久化且能安全放进上游查询参数或路径的任务身份。 */
export function isVideoTaskId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/u.test(value);
}

/** 检查上游 JSON 是否为可读取字段的对象。 */
export function videoResponseObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * 只读一次创建回执并取出任务标识字段。
 * 缺少任务标识时提取业务错误码与展示用消息，不保留完整响应。
 * @param response - 创建请求的响应。
 * @param field - 协议约定的任务标识字段。
 * @returns 可用于续查的任务标识。
 * @throws {VideoProviderError} 响应为空、非 JSON、缺少字段或标识格式无效时抛出 `INVALID_RESPONSE`。
 */
export async function readVideoReceiptId(
  response: Response,
  field: "task_id" | "id",
): Promise<string> {
  const contentType = readSafeVideoContentType(response.headers.get("content-type"));
  let bytes: Buffer;
  try {
    bytes = await readVideoResponseBytes(response, 1024 * 1024);
  } catch (error) {
    if (error instanceof VideoProviderError && error.code === "INVALID_RESPONSE") {
      throw new VideoProviderError("INVALID_RESPONSE", response.status, undefined, {
        reason: "empty_body",
        contentType,
      });
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new VideoProviderError("INVALID_RESPONSE", response.status, undefined, {
      reason:
        contentType && !contentType.includes("json") ? "non_json_content_type" : "invalid_json",
      contentType,
    });
  }

  const record = videoResponseObject(parsed);
  if (!record) {
    throw new VideoProviderError("INVALID_RESPONSE", response.status, undefined, {
      reason: "non_object_json",
      contentType,
    });
  }

  if (!Object.hasOwn(record, field)) {
    const topLevelKeys = Object.keys(record)
      .filter((key) => /^[A-Za-z0-9_.-]{1,40}$/u.test(key))
      .slice(0, 8);
    const provider = readVideoProviderError(record);
    const missingId = field === "id" ? "missing_id" : "missing_task_id";
    throw new VideoProviderError("INVALID_RESPONSE", response.status, undefined, {
      reason:
        provider.providerErrorCode || provider.providerErrorMessage ? "provider_error" : missingId,
      contentType,
      ...provider,
      ...(topLevelKeys.length ? { topLevelKeys } : {}),
    });
  }

  const id = record[field];
  if (isVideoTaskId(id)) return id;
  throw new VideoProviderError("INVALID_RESPONSE", response.status, undefined, {
    reason: field === "id" ? "invalid_id" : "invalid_task_id",
    contentType,
  });
}

/**
 * 读取已完成任务的字节并跟随有界重定向；凭证只发往配置的 API 同源地址。
 * @param send - 视频请求发送函数。
 * @param target - 首跳地址，通常是上游下载端点或结果直链。
 * @param options - 鉴权头、匿名头、API 同源、容量上限、超时和取消信号。
 * @returns 完整读取的结果字节。
 * @throws {VideoProviderError} 重定向链不合法、超过上限或读取失败时抛出。
 */
export async function fetchVideoResultBytes(
  send: ReturnType<typeof createVideoFetch>,
  target: URL,
  options: {
    readonly authorizedHeaders: Readonly<Record<string, string>>;
    readonly anonymousHeaders: Readonly<Record<string, string>>;
    readonly authorizedOrigin: string;
    readonly maxBytes: number;
    readonly timeoutMs: number;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<Buffer> {
  let url = target;
  for (let hop = 0; hop <= MAX_RESULT_REDIRECTS; hop += 1) {
    const authorized = url.origin === options.authorizedOrigin;
    const response = await send(
      url,
      {
        method: "GET",
        headers: authorized ? options.authorizedHeaders : options.anonymousHeaders,
        redirect: "manual",
        signal: options.signal ?? null,
      },
      options.timeoutMs,
    );
    if (!REDIRECT_STATUSES.has(response.status))
      return readVideoResponseBytes(response, options.maxBytes);
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    if (!location) throw new VideoProviderError("INVALID_RESPONSE");
    url = parseVideoHttpsUrl(location, "INVALID_RESPONSE", url);
  }
  throw new VideoProviderError("INVALID_RESPONSE");
}

/** 读取有界 JSON 对象，使用固定错误码，响应正文不进入错误或日志。 */
export async function readVideoResponseObject(
  response: Response,
  limit = 1024 * 1024,
): Promise<Record<string, unknown>> {
  const bytes = await readVideoResponseBytes(response, limit);
  try {
    const result = videoResponseObject(JSON.parse(bytes.toString("utf8")));
    if (result) return result;
  } catch {
    // 上游回执格式不合法。
  }
  throw new VideoProviderError("INVALID_RESPONSE");
}

/** 将上游的延迟秒数或 HTTP-date 转为毫秒。 */
function videoRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isSafeInteger(delay) ? Math.max(0, delay) : undefined;
}

/** 流式读取并执行容量上限，拒绝空响应及未完整读取的数据。 */
export async function readVideoResponseBytes(response: Response, limit: number): Promise<Buffer> {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw new VideoProviderError("RESPONSE_TOO_LARGE");
  }
  if (!response.body) throw new VideoProviderError("INVALID_RESPONSE");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        throw new VideoProviderError("RESPONSE_TOO_LARGE");
      }
      chunks.push(chunk.value);
    }
    if (!length) throw new VideoProviderError("INVALID_RESPONSE");
    return Buffer.concat(chunks, length);
  } catch (error) {
    if (error instanceof VideoProviderError) throw error;
    throw VideoProviderError.fromNetwork(error, "response-body", response.status);
  } finally {
    reader.releaseLock();
  }
}

/** 提取响应 Content-Type 媒体类型（去除参数），不合法时返回 undefined。 */
export function readSafeVideoContentType(header: string | null): string | undefined {
  const mediaType = header?.split(";")[0]?.trim().toLowerCase();
  return mediaType && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(mediaType)
    ? mediaType
    : undefined;
}

/**
 * 从上游 JSON 对象提取受限格式的结构化错误码（如 base_resp.status_code 或 error.type/code）。
 * 不提取自由文本消息，避免日志泄露原始响应正文。
 */
export function extractSafeVideoProviderErrorCode(
  record: Record<string, unknown>,
): string | undefined {
  const baseResp = videoResponseObject(record["base_resp"]);
  const baseStatusCode = baseResp?.["status_code"];
  if (
    typeof baseStatusCode === "number" &&
    Number.isInteger(baseStatusCode) &&
    baseStatusCode !== 0
  )
    return String(baseStatusCode);
  const nestedError = videoResponseObject(record["error"]);
  for (const candidate of [nestedError?.["code"], nestedError?.["type"], record["code"]]) {
    if (typeof candidate === "number" && Number.isInteger(candidate) && candidate !== 0)
      return String(candidate);
    if (typeof candidate === "string" && /^[A-Za-z0-9_.-]{1,64}$/u.test(candidate))
      return candidate;
  }
  return undefined;
}

/** HTTP 错误和缺少任务编号的业务错误共用解析逻辑，非空消息按原文展示。 */
function readVideoProviderError(record: Record<string, unknown>) {
  const message = videoResponseObject(record["error"])?.["message"];
  return {
    providerErrorCode: extractSafeVideoProviderErrorCode(record),
    providerErrorMessage: typeof message === "string" && message.trim() ? message : undefined,
  };
}

/** 有界读取非 2xx JSON 错误；无法解析时仍保留 HTTP 诊断。 */
async function readHttpErrorDiagnostic(
  response: Response,
): Promise<VideoResponseDiagnostic | undefined> {
  const contentType = readSafeVideoContentType(response.headers.get("content-type"));
  if (!contentType?.includes("json")) {
    await response.body?.cancel().catch(() => undefined);
    return contentType ? { reason: "provider_error", contentType } : undefined;
  }
  try {
    const bytes = await readVideoResponseBytes(response, 64 * 1024);
    const record = videoResponseObject(JSON.parse(bytes.toString("utf8")));
    return { reason: "provider_error", contentType, ...(record && readVideoProviderError(record)) };
  } catch {
    return { reason: "provider_error", contentType };
  }
}

/** 从有界异常链读取固定格式的错误码和标准取消标识。 */
function readTransportCode(error: unknown): string | undefined {
  let cause = error;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth += 1) {
    const code = "code" in cause ? cause.code : undefined;
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/u.test(code)) return code;
    if (cause.name === "TimeoutError" || cause.name === "AbortError") return cause.name;
    cause = cause.cause;
  }
  return undefined;
}
