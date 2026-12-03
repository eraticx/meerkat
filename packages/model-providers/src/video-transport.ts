import { Buffer } from "node:buffer";

import { createModelFetch } from "./fetch.js";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type VideoNetworkPhase = "request" | "response-body";

/** 固定错误码用于安全诊断。创建请求的传输失败可能发生在任务已创建之后；QUEUE_FULL 表示供应商在入队前明确拒绝创建。 */
export class VideoProviderError extends Error {
  public constructor(
    public readonly code:
      | "INVALID_REQUEST"
      | "QUEUE_FULL"
      | "HTTP_ERROR"
      | "NETWORK_ERROR"
      | "INVALID_RESPONSE"
      | "RESPONSE_TOO_LARGE",
    public readonly httpStatus?: number,
    public readonly retryAfterMs?: number,
    /** 创建回执解析失败时的文本，供本地运行日志使用。 */
    public readonly responseBody?: string,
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
    isQueueFull?: (response: Response) => Promise<boolean>,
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
    if (isQueueFull && (await isQueueFull(response)))
      throw new VideoProviderError("QUEUE_FULL", response.status, retryAfterMs);
    await response.body?.cancel().catch(() => undefined);
    throw new VideoProviderError("HTTP_ERROR", response.status, retryAfterMs);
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
  const basePath = url.pathname.replace(/\/+$/u, "");
  url.pathname = basePath.endsWith(resource) ? basePath : `${basePath}${resource}`;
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
