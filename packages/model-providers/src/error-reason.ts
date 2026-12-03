/**
 * 提取异常链深处的原始消息和错误码，遮蔽 URL、私有路径及凭证，不复制堆栈或响应对象。
 * @param error - 原始异常；兼容字符串、cause 和聚合异常，有界遍历以避免循环。
 * @param secrets - 需要额外遮蔽的已知凭证；空值忽略。
 * @returns 最多 300 字符的脱敏原因，没有可读消息或错误码时返回 undefined。
 */
export function getErrorReason(
  error: unknown,
  secrets: readonly string[] = [],
): string | undefined {
  if (typeof error === "string") return sanitizeErrorReason(error, secrets) || undefined;
  const pending = [error];
  const seen = new Set<object>();
  let detail: string | undefined;
  for (let index = 0; index < pending.length && index < 20; index += 1) {
    const current = pending[index];
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    const message = typeof record["message"] === "string" ? record["message"].trim() : "";
    const code = typeof record["code"] === "string" ? record["code"] : "";
    if (message || code) {
      detail =
        sanitizeErrorReason(
          code && !message.includes(code) ? `${message} (${code})` : message,
          secrets,
        ) || detail;
    }
    if (record["cause"]) pending.push(record["cause"]);
    if (Array.isArray(record["errors"])) pending.push(...record["errors"].slice(0, 4));
  }
  return detail;
}

/** 脱敏后保留原始描述；不将底层异常归纳为预设的网络分类。 */
function sanitizeErrorReason(value: string, secrets: readonly string[]): string {
  for (const secret of secrets) {
    if (secret) value = value.replaceAll(secret, "<redacted>");
  }
  return Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127 ? " " : character;
  })
    .join("")
    .replace(/(["'])(?:[A-Za-z]:\\|~?[\\/]).*?\1/g, "<path>")
    .replace(/https?:\/\/\S+/gi, "<url>")
    .replace(/(?:[A-Za-z]:\\|~?[\\/])(?:[^\s<>:"|?*]+[\\/])+[^\s<>:"|?*]*/g, "<path>")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer <redacted>")
    .replace(
      /\b(api[_ -]?key|access[_ -]?token|token|secret|password)["']?\s*[:=]\s*["']?[^\s,;"']+/gi,
      "$1=<redacted>",
    )
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "<redacted>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}
