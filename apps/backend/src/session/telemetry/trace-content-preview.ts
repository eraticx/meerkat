type PreviewValue =
  string | number | boolean | null | PreviewValue[] | { [key: string]: PreviewValue };
const sensitiveKey =
  /api.?key|authorization|credential|password|secret|token|raw.?response|diagnostics/i;
const privatePath = /(?:\/(?:Users|home|private|Volumes)\/[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+)/gu;

/**
 * Produces diagnostic JSON text from a bounded copy, redacting credentials, paths and image bytes before encoding.
 * Visits at most 1,024 nodes / 16 levels / 16 KiB compact JSON; overflow omits the whole preview, preserving canonical Entry reads.
 */
export function traceContentPreview(value: unknown): string {
  if (value === undefined) return "";
  let nodes = 1024;
  let bytes = 16 * 1024;
  const overflow = new Error("Trace content preview exceeds its bounds.");
  const spend = (size: number) => {
    bytes -= size;
    if (bytes < 0) throw overflow;
  };
  const string = (input: string) => {
    const text = input.slice(0, 4000).replace(privatePath, "[redacted path]");
    spend(Buffer.byteLength(JSON.stringify(text)));
    return text;
  };
  const copy = (input: unknown, depth: number): PreviewValue => {
    if (--nodes < 0 || depth > 16) throw overflow;
    if (typeof input === "string") return string(input);
    if (input === null || typeof input === "boolean" || typeof input === "number") {
      const scalar = typeof input === "number" && !Number.isFinite(input) ? null : input;
      spend(Buffer.byteLength(JSON.stringify(scalar)));
      return scalar;
    }
    if (!input || typeof input !== "object") throw overflow;
    const record = input as Record<string, unknown>;
    const mediaType = record["mimeType"] ?? record["mediaType"];
    if (
      record["type"] === "image" ||
      (typeof record["data"] === "string" &&
        typeof mediaType === "string" &&
        mediaType.startsWith("image/"))
    )
      return string("[image]");
    spend(2);
    if (Array.isArray(input)) {
      const result: PreviewValue[] = [];
      for (const item of input) {
        spend(1);
        result.push(copy(item, depth + 1));
      }
      return result;
    }
    if (![Object.prototype, null].includes(Object.getPrototypeOf(input) as object | null))
      throw overflow;
    const result: Record<string, PreviewValue> = {};
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue;
      if (--nodes < 0) throw overflow;
      // Never truncate a key and accidentally expose the value of a hidden credential field.
      if (key.length > 256) throw overflow;
      const item = record[key];
      if (item === undefined) continue;
      spend(2);
      const safeKey = string(key);
      const safeValue = sensitiveKey.test(key) ? string("[redacted]") : copy(item, depth + 1);
      Object.defineProperty(result, safeKey, { value: safeValue, enumerable: true });
    }
    return result;
  };
  try {
    // Pretty printing only sees the bounded copy; depth and node limits also bound indentation amplification.
    return JSON.stringify(copy(value, 0), null, 2).slice(0, 32_000);
  } catch {
    return "[内容超出诊断预览范围]";
  }
}
