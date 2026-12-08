import { MAX_BACKEND_LOG_DIAGNOSTIC_BYTES } from "@meerkat/protocol";

const MAX_LOG_RECORD_BYTES = 12 * 1024;
const MAX_LOG_FIELDS = 32;
const MAX_LIST_ITEMS = 24;

export type RuntimeLogLevel = "info" | "warn" | "error";
type RuntimeLogValue = string | number | boolean | null | readonly string[];

/** Caller-selected diagnostic summaries; never pass errors, requests or raw provider data. */
export type RuntimeLogFields = Readonly<Record<string, RuntimeLogValue | undefined>>;

/** Encodes one bounded, single-line record, including the final newline in its byte budget. */
export function encodeLogRecord(
  level: RuntimeLogLevel,
  module: string,
  event: string,
  fields: RuntimeLogFields,
): Buffer {
  const header = timestamp(new Date()) + " " + level.toUpperCase().padEnd(5);
  const budget = MAX_LOG_RECORD_BYTES - 96;
  let line =
    module.length + event.length <= budget
      ? header + " " + encodeJson(event).slice(1, -1) + " | module=" + encodeValue(module, budget)
      : "";
  if (!line || Buffer.byteLength(line) > budget)
    line = header + " Log header exceeded byte budget | logHeaderOmitted=true";
  let bytes = Buffer.byteLength(line);
  let visited = 0;
  let omitted = 0;
  let encodingErrors = 0;
  for (const key in fields) {
    if (!Object.hasOwn(fields, key)) continue;
    if (visited++ === MAX_LOG_FIELDS) break;
    try {
      const value = fields[key];
      if (value === undefined) continue;
      const remaining = budget - bytes - 2;
      const name = encodeValue(key, remaining);
      if (name === undefined) {
        omitted++;
        continue;
      }
      const encoded = encodeValue(value, remaining - Buffer.byteLength(name));
      if (encoded === undefined) {
        omitted++;
        continue;
      }
      const field = " " + name + "=" + encoded;
      const length = Buffer.byteLength(field);
      if (bytes + length > budget) omitted++;
      else {
        line += field;
        bytes += length;
      }
    } catch {
      encodingErrors++;
    }
  }
  if (omitted) line += " logOmittedFields=" + omitted;
  if (encodingErrors) line += " logEncodingErrors=" + encodingErrors;
  if (visited > MAX_LOG_FIELDS) line += " logFieldsTruncated=true";
  return Buffer.from(line + "\n");
}

/** Selects a short UTF-8 excerpt without its newline or a split code point. */
export function logDiagnostic(record: Buffer): string {
  if (record.length <= MAX_BACKEND_LOG_DIAGNOSTIC_BYTES + 1)
    return record.toString("utf8", 0, record.length - 1);
  let end = MAX_BACKEND_LOG_DIAGNOSTIC_BYTES - 3;
  while (((record[end] ?? 0) & 0xc0) === 0x80) end--;
  return record.toString("utf8", 0, end) + "...";
}

/**
 * 按 JSON 编码后的 UTF-8 字节上限截断日志字符串，避免超长字段在编码阶段被整项丢弃。
 * @param value 原始日志文本。
 * @param maxEncodedBytes 经 encodeJson 编码后的最大 UTF-8 字节数（须足够容纳省略号）。
 * @returns 未超限时原样返回；超限时在合法 UTF-16 代理对边界截断并追加 `...`。
 */
export function truncateLogString(value: string, maxEncodedBytes: number): string {
  if (value.length <= maxEncodedBytes && Buffer.byteLength(encodeJson(value)) <= maxEncodedBytes) {
    return value;
  }
  let low = 0;
  let high = Math.min(value.length, maxEncodedBytes);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = value.slice(0, adjustSurrogateBoundary(value, mid)) + "...";
    if (Buffer.byteLength(encodeJson(candidate)) <= maxEncodedBytes) low = mid;
    else high = mid - 1;
  }
  return value.slice(0, adjustSurrogateBoundary(value, low)) + "...";
}

function adjustSurrogateBoundary(value: string, index: number): number {
  if (index <= 0 || index >= value.length) return index;
  const code = value.charCodeAt(index - 1);
  return code >= 0xd800 && code <= 0xdbff ? index - 1 : index;
}

function encodeValue(value: RuntimeLogValue, budget: number): string | undefined {
  if (budget <= 0) return undefined;
  if (typeof value === "string") {
    if (value.length > budget) return undefined;
    return /^[A-Za-z0-9._:@/-]+$/u.test(value) ? value : encodeJson(value);
  }
  if (value !== null && typeof value === "object") {
    if (!Array.isArray(value) || value.length > MAX_LIST_ITEMS) return undefined;
    for (const item of value) {
      if (typeof item !== "string") return undefined;
      budget -= item.length;
      if (budget < 0) return undefined;
    }
  }
  return encodeJson(value);
}

function encodeJson(value: RuntimeLogValue): string {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/gu,
    (character) => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

function timestamp(value: Date): string {
  const offset = -value.getTimezoneOffset();
  const local = new Date(value.getTime() + offset * 60_000);
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0");
  const minutes = String(Math.abs(offset) % 60).padStart(2, "0");
  return local.toISOString().slice(0, -1) + (offset >= 0 ? "+" : "-") + hours + ":" + minutes;
}
