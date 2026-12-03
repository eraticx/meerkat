const MAX_CONNECTION_REASON_LENGTH = 300;
const HTTP_STATUS_MIN = 100;
const HTTP_STATUS_MAX = 599;

/** Structured, public-safe MCP connection failure surfaced to settings UI and diagnostics. */
export interface McpConnectionFailure {
  /** Bounded diagnostic reason without URLs, local paths, or common credential forms. */
  readonly reason: string;
  /** Upstream HTTP status code when the failure originated from an HTTP response, otherwise null. */
  readonly httpStatus: number | null;
}

/** Optional transport-level context used when an error omits its originating HTTP status. */
export interface DescribeMcpConnectionErrorOptions {
  /** HTTP status observed during an OAuth unauthorized challenge (e.g. 401 or 403). */
  readonly fallbackHttpStatus?: number | null;
}

/**
 * Extracts a bounded, credential-safe failure reason and HTTP status code from an MCP error.
 *
 * @param error - Unknown error raised while starting, connecting to, or reading an MCP server.
 * @param options - Optional transport context such as the HTTP status of an auth challenge.
 * @returns Public-safe failure reason (at most 300 characters) and optional HTTP status code.
 */
export function describeMcpConnectionFailure(
  error: unknown,
  options?: DescribeMcpConnectionErrorOptions,
): McpConnectionFailure {
  if (error instanceof Error && error.name === "AbortError") {
    return { reason: "连接已取消", httpStatus: null };
  }

  const errorCode = extractErrorCode(error);
  if (errorCode === "ENOENT" || (error instanceof Error && error.message.includes("ENOENT"))) {
    return { reason: "找不到指定的启动命令或可执行文件（ENOENT）", httpStatus: null };
  }
  if (errorCode === "EACCES") {
    return { reason: "没有权限执行指定的启动命令（EACCES）", httpStatus: null };
  }

  if (isOAuthAuthorizationRequiredError(error)) {
    const httpStatus = toValidHttpStatus(options?.fallbackHttpStatus) ?? 401;
    const reason =
      httpStatus === 403 ? "权限范围不足，需要重新完成 OAuth 授权" : "需要完成 OAuth 授权登录";
    return { reason, httpStatus };
  }

  const httpStatus = extractHttpStatus(error);
  if (httpStatus !== null) {
    return {
      reason: describeHttpFailureReason(error, httpStatus),
      httpStatus,
    };
  }

  const timeoutReason = describeTimeoutFailure(error, errorCode);
  if (timeoutReason) {
    return { reason: timeoutReason, httpStatus: null };
  }

  if (isJsonRpcError(error)) {
    const detail = sanitizePublicErrorText(error.message);
    const reason = detail ? `JSON-RPC ${error.code}：${detail}` : `JSON-RPC 错误（${error.code}）`;
    return { reason: truncatePublicText(reason, MAX_CONNECTION_REASON_LENGTH), httpStatus: null };
  }

  if (error instanceof Error && error.name === "McpConnectionClosedError") {
    const raw = error.message.trim();
    const detail =
      raw === "" || raw === "MCP connection closed" ? "" : sanitizePublicErrorText(raw);
    const reason = detail ? `连接意外关闭：${detail}` : "连接意外关闭";
    return { reason: truncatePublicText(reason, MAX_CONNECTION_REASON_LENGTH), httpStatus: null };
  }

  const networkReason = describeNetworkFailure(error, errorCode);
  if (networkReason) {
    return {
      reason: truncatePublicText(networkReason, MAX_CONNECTION_REASON_LENGTH),
      httpStatus: null,
    };
  }

  const rawMessage =
    error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const detail = sanitizePublicErrorText(rawMessage);
  return {
    reason: detail
      ? truncatePublicText(detail, MAX_CONNECTION_REASON_LENGTH)
      : "无法连接或读取 MCP 服务",
    httpStatus: null,
  };
}

/**
 * Formats a structured MCP connection failure into a single user-facing sentence.
 *
 * @param failure - Structured failure reason and optional HTTP status code.
 * @returns Public-safe message suitable for API error responses and alert banners.
 */
export function formatMcpConnectionError(failure: McpConnectionFailure): string {
  return failure.httpStatus !== null
    ? `MCP 连接失败（HTTP ${failure.httpStatus}）：${failure.reason}`
    : `MCP 连接失败：${failure.reason}`;
}

/**
 * Converts an MCP transport or discovery failure into a bounded, credential-safe message.
 *
 * @param error - Unknown error raised while starting, connecting to, or reading an MCP server.
 * @param options - Optional transport context such as the HTTP status of an auth challenge.
 * @returns A user-facing diagnostic without URLs, local paths, or common credential forms.
 */
export function describeMcpConnectionError(
  error: unknown,
  options?: DescribeMcpConnectionErrorOptions,
): string {
  return formatMcpConnectionError(describeMcpConnectionFailure(error, options));
}

function describeHttpFailureReason(error: unknown, httpStatus: number): string {
  const errorName = error instanceof Error ? error.name : "";
  const bodyDetail = extractBodyDetail(extractHttpBody(error), httpStatus);

  if (errorName === "McpAuthRequiredError") {
    const reason = bodyDetail ? `需要身份认证：${bodyDetail}` : "需要身份认证";
    return truncatePublicText(reason, MAX_CONNECTION_REASON_LENGTH);
  }
  if (errorName === "McpSessionExpiredError") {
    const reason = bodyDetail ? `MCP 会话已过期：${bodyDetail}` : "MCP 会话已过期";
    return truncatePublicText(reason, MAX_CONNECTION_REASON_LENGTH);
  }
  if (errorName === "OAuthRegistrationError") {
    const reason = bodyDetail ? `OAuth 客户端注册失败：${bodyDetail}` : "OAuth 客户端注册失败";
    return truncatePublicText(reason, MAX_CONNECTION_REASON_LENGTH);
  }
  if (bodyDetail) {
    return truncatePublicText(bodyDetail, MAX_CONNECTION_REASON_LENGTH);
  }

  const message = error instanceof Error ? error.message.trim() : "";
  const unsupportedContentType = /^Unsupported MCP (GET )?response content type:\s*(.+)$/i.exec(
    message,
  );
  if (unsupportedContentType) {
    const contentType = sanitizePublicErrorText(unsupportedContentType[2] ?? "");
    const prefix = unsupportedContentType[1]
      ? "GET 事件流响应类型不受支持"
      : "服务响应类型不受支持";
    const reason = contentType ? `${prefix}（Content-Type: ${contentType}）` : prefix;
    return truncatePublicText(reason, MAX_CONNECTION_REASON_LENGTH);
  }

  const strippedMessage = stripHttpStatusPrefix(message, httpStatus);
  const messageDetail = strippedMessage ? extractBodyDetail(strippedMessage, httpStatus) : "";
  if (messageDetail) {
    return truncatePublicText(messageDetail, MAX_CONNECTION_REASON_LENGTH);
  }

  return defaultHttpStatusReason(httpStatus);
}

function extractBodyDetail(raw: string, httpStatus: number): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const fromJson = extractJsonErrorMessage(trimmed);
  if (fromJson) {
    const sanitized = stripRedundantLeadingStatus(sanitizePublicErrorText(fromJson), httpStatus);
    if (sanitized) return sanitized;
  }

  const fromHtml = extractHtmlSummary(trimmed);
  if (fromHtml) {
    const sanitized = stripRedundantLeadingStatus(sanitizePublicErrorText(fromHtml), httpStatus);
    if (sanitized) return sanitized;
  }

  return stripRedundantLeadingStatus(sanitizePublicErrorText(trimmed), httpStatus);
}

function extractJsonErrorMessage(value: string): string | null {
  if (!value.startsWith("{") && !value.startsWith("[")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;

  if (record["error"] && typeof record["error"] === "object" && !Array.isArray(record["error"])) {
    const nested = record["error"] as Record<string, unknown>;
    const nestedMessage = firstNonEmptyString(
      nested["message"],
      nested["error_description"],
      nested["detail"],
      nested["reason"],
      nested["msg"],
    );
    if (nestedMessage) return nestedMessage;
  }

  return firstNonEmptyString(
    record["error_description"],
    record["message"],
    record["msg"],
    record["detail"],
    record["reason"],
    record["error"],
  );
}

function extractHtmlSummary(value: string): string | null {
  if (!/<(?:!doctype|html|head|body|title|h1|p|div)\b/i.test(value)) return null;
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(value);
  if (titleMatch?.[1]?.trim()) {
    return decodeBasicHtmlEntities(titleMatch[1]);
  }
  const headingMatch = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(value);
  if (headingMatch?.[1]?.trim()) {
    return decodeBasicHtmlEntities(headingMatch[1].replace(/<[^>]+>/g, " "));
  }
  const stripped = decodeBasicHtmlEntities(
    value
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  );
  return stripped.trim() || null;
}

function decodeBasicHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function stripHttpStatusPrefix(message: string, httpStatus: number): string {
  const genericPrefix = new RegExp(
    `^MCP HTTP request failed with status ${String(httpStatus)}(?:\\s*:\\s*)?`,
    "i",
  );
  if (genericPrefix.test(message)) {
    return message.replace(genericPrefix, "").trim();
  }
  return message;
}

function stripRedundantLeadingStatus(value: string, httpStatus: number): string {
  const statusText = String(httpStatus);
  if (value === statusText) return "";
  const leading = new RegExp(`^(?:HTTP\\s+)?${statusText}(?:\\s*[:\\-–—]\\s*|\\s+)`, "i");
  const stripped = value.replace(leading, "").trim();
  return stripped;
}

function defaultHttpStatusReason(status: number): string {
  switch (status) {
    case 400:
      return "请求参数或格式无效";
    case 401:
      return "需要身份认证";
    case 403:
      return "拒绝访问";
    case 404:
      return "服务端点不存在";
    case 405:
      return "服务不支持该请求方法";
    case 408:
      return "请求超时";
    case 429:
      return "请求过于频繁";
    case 500:
      return "服务器内部错误";
    case 502:
      return "上游网关错误";
    case 503:
      return "服务暂时不可用";
    case 504:
      return "上游网关超时";
    default:
      if (status >= 400 && status < 500) return "客户端请求被拒绝";
      if (status >= 500 && status < 600) return "服务端响应异常";
      return "HTTP 响应异常";
  }
}

function describeTimeoutFailure(error: unknown, errorCode: string | null): string | null {
  if (error instanceof Error && error.name === "McpTimeoutError") {
    const timeoutMs =
      "timeoutMs" in error &&
      typeof error.timeoutMs === "number" &&
      Number.isFinite(error.timeoutMs)
        ? error.timeoutMs
        : null;
    if (timeoutMs !== null && timeoutMs > 0) {
      const seconds = Math.max(1, Math.round(timeoutMs / 1_000));
      return `请求超时（${String(seconds)}s）`;
    }
    return "请求超时";
  }
  if (
    (error instanceof Error && error.name === "TimeoutError") ||
    errorCode === "ETIMEDOUT" ||
    errorCode === "UND_ERR_CONNECT_TIMEOUT" ||
    errorCode === "UND_ERR_HEADERS_TIMEOUT" ||
    errorCode === "UND_ERR_BODY_TIMEOUT"
  ) {
    return errorCode ? `连接超时（${errorCode}）` : "连接超时";
  }
  return null;
}

function describeNetworkFailure(error: unknown, errorCode: string | null): string | null {
  if (errorCode) {
    switch (errorCode) {
      case "ECONNREFUSED":
        return "连接被拒绝（ECONNREFUSED）";
      case "ENOTFOUND":
      case "EAI_AGAIN":
        return `域名解析失败（${errorCode}）`;
      case "ECONNRESET":
      case "EPIPE":
      case "UND_ERR_SOCKET":
        return `连接意外中断（${errorCode}）`;
      case "EHOSTUNREACH":
      case "ENETUNREACH":
        return `无法访问目标主机（${errorCode}）`;
      default:
        if (
          errorCode.startsWith("CERT_") ||
          errorCode.startsWith("ERR_TLS_") ||
          errorCode.startsWith("DEPTH_") ||
          errorCode.startsWith("SELF_SIGNED_") ||
          errorCode.startsWith("UNABLE_TO_VERIFY_")
        ) {
          return `TLS 证书校验失败（${errorCode}）`;
        }
    }
  }

  const rootCause = collectErrorChain(error).at(-1);
  const rootMessage = rootCause instanceof Error ? sanitizePublicErrorText(rootCause.message) : "";
  if (error instanceof Error && /^fetch failed$/i.test(error.message.trim())) {
    if (rootMessage && errorCode) return `网络请求失败（${errorCode}）：${rootMessage}`;
    if (errorCode) return `网络请求失败（${errorCode}）`;
    if (rootMessage) return `网络请求失败：${rootMessage}`;
    return "网络请求失败";
  }
  return null;
}

function isOAuthAuthorizationRequiredError(error: unknown): boolean {
  return error instanceof Error && error.name === "McpOAuthAuthorizationRequiredError";
}

function isJsonRpcError(error: unknown): error is Error & { readonly code: number } {
  return (
    error instanceof Error &&
    error.name === "McpError" &&
    "code" in error &&
    typeof error.code === "number" &&
    Number.isInteger(error.code)
  );
}

function extractHttpStatus(error: unknown): number | null {
  const candidates = collectErrorChain(error);

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const record = candidate as Record<string, unknown>;
    const direct =
      toValidHttpStatus(record["status"]) ??
      toValidHttpStatus(record["statusCode"]) ??
      (record["response"] && typeof record["response"] === "object"
        ? toValidHttpStatus((record["response"] as Record<string, unknown>)["status"])
        : null);
    if (direct !== null) return direct;
  }

  for (const candidate of candidates) {
    const message =
      candidate instanceof Error
        ? candidate.message
        : typeof candidate === "string"
          ? candidate
          : "";
    const match =
      /\b(?:with\s+status|HTTP(?:\s+status)?|status\s+code)\s*[:=]?\s*([1-5]\d{2})\b/i.exec(
        message,
      );
    if (match?.[1]) {
      const parsed = toValidHttpStatus(Number(match[1]));
      if (parsed !== null) return parsed;
    }
  }

  return null;
}

function extractHttpBody(error: unknown): string {
  for (const candidate of collectErrorChain(error)) {
    if (!candidate || typeof candidate !== "object") continue;
    const body = (candidate as Record<string, unknown>)["body"];
    if (typeof body === "string" && body.trim().length > 0) return body;
  }
  return "";
}

function extractErrorCode(error: unknown): string | null {
  for (const candidate of collectErrorChain(error)) {
    if (!candidate || typeof candidate !== "object") continue;
    const code = (candidate as Record<string, unknown>)["code"];
    if (typeof code === "string" && code.trim().length > 0) return code.trim();
  }
  return null;
}

function collectErrorChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (chain.includes(current)) break;
    chain.push(current);
    if (typeof current !== "object") break;
    if (current instanceof AggregateError && current.errors.length > 0) {
      current = current.errors[0];
      continue;
    }
    current = (current as { readonly cause?: unknown }).cause;
  }
  return chain;
}

function toValidHttpStatus(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= HTTP_STATUS_MIN &&
    value <= HTTP_STATUS_MAX
    ? value
    : null;
}

function firstNonEmptyString(...values: readonly unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return null;
}

function sanitizePublicErrorText(value: string): string {
  return replaceControlCharacters(value)
    .replace(/(["'])(?:[A-Za-z]:\\|~?[\\/]).*?\1/g, "<path>")
    .replace(/https?:\/\/\S+/gi, "<url>")
    .replace(/(?:[A-Za-z]:\\|~?[\\/])(?:[^\s<>:"|?*]+[\\/])+[^\s<>:"|?*]*/g, "<path>")
    .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, "$1 <redacted>")
    .replace(
      /\b(api[_-]?key|access[_-]?token|token|secret|password)["']?\s*[:=]\s*["']?[^\s,;"']+/gi,
      "$1=<redacted>",
    )
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "<redacted>")
    .replace(/\s+/g, " ")
    .trim();
}

function truncatePublicText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function replaceControlCharacters(value: string): string {
  return Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127 ? " " : character;
  }).join("");
}
