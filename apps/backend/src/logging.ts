import { appendFile, chmod, mkdir, open, rename, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";

const MAX_LOG_FILE_BYTES = 30 * 1024 * 1024;
const LOG_BACKUP_COUNT = 2;
const MAX_LOG_TEXT_LENGTH = 500;
const MAX_LOG_RESPONSE_LENGTH = 16 * 1024;

type RuntimeLogLevel = "info" | "error";
type RuntimeLogValue = string | number | boolean | null | undefined;

/** Bounded primitive metadata appended as readable `key=value` pairs. */
export type RuntimeLogFields = Readonly<Record<string, RuntimeLogValue>>;

let activeWriter: RuntimeLogWriter | null = null;

/** Serializes asynchronous appends and size-based rotation for one runtime log file. */
class RuntimeLogWriter {
  private pendingWrite = Promise.resolve();
  private currentSize = 0;
  private closed = false;

  public constructor(private readonly logFile: string) {}

  /** Creates the private log file and rotates an oversized file left by a previous process. */
  public async initialize(): Promise<void> {
    await mkdir(dirname(this.logFile), { recursive: true, mode: 0o700 });
    await ensurePrivateFile(this.logFile);
    this.currentSize = (await stat(this.logFile)).size;
    if (this.currentSize >= MAX_LOG_FILE_BYTES) {
      await rotateLogFiles(this.logFile);
      await ensurePrivateFile(this.logFile);
      this.currentSize = 0;
    }
  }

  /** Queues one complete text line so concurrent events cannot interleave. */
  public write(line: string): void {
    if (this.closed) return;
    this.pendingWrite = this.pendingWrite
      .then(async () => {
        const bytes = Buffer.byteLength(line);
        if (this.currentSize > 0 && this.currentSize + bytes > MAX_LOG_FILE_BYTES) {
          await rotateLogFiles(this.logFile);
          this.currentSize = 0;
        }
        await appendFile(this.logFile, line, { encoding: "utf8", flag: "a", mode: 0o600 });
        this.currentSize += bytes;
      })
      .catch((error: unknown) => {
        this.closed = true;
        console.error("[meerkat] Runtime log write failed", safeErrorCode(error));
      });
  }

  /** Prevents new writes and waits for the queued file operation to settle. */
  public async close(): Promise<void> {
    this.closed = true;
    await this.pendingWrite;
  }
}

/**
 * Initializes bounded runtime logging at the Backend-owned path.
 *
 * @param logFile - Absolute current-log path below the active environment data root.
 * @returns Whether the private log file could be opened; logging failure does not block startup.
 */
export async function initializeRuntimeLogging(logFile: string): Promise<boolean> {
  await closeRuntimeLogging();
  const writer = new RuntimeLogWriter(logFile);
  try {
    await writer.initialize();
    activeWriter = writer;
    return true;
  } catch (error) {
    console.error("[meerkat] Runtime logging unavailable", safeErrorCode(error));
    return false;
  }
}

/**
 * Waits until every queued runtime log entry has reached the file.
 *
 * Further events are ignored until logging is initialized again.
 */
export async function closeRuntimeLogging(): Promise<void> {
  const writer = activeWriter;
  activeWriter = null;
  await writer?.close();
}

/**
 * Writes one informational application lifecycle event.
 *
 * @param message - Stable event description without user content.
 * @param fields - Primitive, non-secret diagnostic metadata.
 */
export function logRuntimeInfo(message: string, fields: RuntimeLogFields = {}): void {
  writeRuntimeLog("info", message, fields);
}

/**
 * Writes one error event with bounded diagnostic metadata.
 * @param message - Stable event description owned by the caller.
 * @param fields - Primitive, non-secret diagnostic metadata.
 * @param responseBody - Optional upstream response text, redacted and bounded before logging.
 */
export function logRuntimeError(
  message: string,
  fields: RuntimeLogFields = {},
  responseBody?: string,
): void {
  writeRuntimeLog("error", message, fields, responseBody);
}

/**
 * Writes safe metadata for an unknown failure without serializing its response, headers or cause.
 *
 * @param message - Stable event description owned by the caller.
 * @param error - Unknown thrown value; only bounded name, code, message and source origin are kept.
 * @param fields - Additional primitive correlation metadata that must not contain user content.
 */
export function logRuntimeFailure(
  message: string,
  error: unknown,
  fields: RuntimeLogFields = {},
): void {
  const failure = toRecord(error);
  writeRuntimeLog("error", message, {
    ...fields,
    errorName: readShortString(failure, "name") ?? errorType(error),
    errorCode: readErrorCode(failure),
    errorMessage:
      sanitizeLogText(readString(failure, "message")) ??
      (typeof error === "string" ? sanitizeLogText(error) : undefined),
    origin: extractStackOrigin(readString(failure, "stack")),
  });
}

function writeRuntimeLog(
  level: RuntimeLogLevel,
  message: string,
  fields: RuntimeLogFields,
  responseBody?: string,
): void {
  const sanitized = sanitizeFields(fields);
  if (responseBody !== undefined)
    sanitized["responseBody"] = limitLogText(redactLogText(responseBody), MAX_LOG_RESPONSE_LENGTH);
  const details = Object.entries(sanitized)
    .map(([key, value]) => `${key}=${formatLogValue(value)}`)
    .join(" ");
  const line = `${formatRuntimeLogTimestamp(new Date())} ${level.toUpperCase().padEnd(5)} ${sanitizeLogText(message) ?? "Runtime event"}${details ? ` | ${details}` : ""}\n`;
  activeWriter?.write(line);
  if (level === "error") console.error(line.trimEnd());
}

/** Formats an event time in the system timezone, retaining milliseconds and its UTC offset. */
function formatRuntimeLogTimestamp(value: Date): string {
  const offsetMinutes = -value.getTimezoneOffset();
  const localTime = new Date(value.getTime() + offsetMinutes * 60_000);
  const absoluteOffset = Math.abs(offsetMinutes);
  const offsetHours = String(Math.floor(absoluteOffset / 60)).padStart(2, "0");
  const offsetRemainder = String(absoluteOffset % 60).padStart(2, "0");
  const offsetSign = offsetMinutes >= 0 ? "+" : "-";
  return `${localTime.toISOString().slice(0, -1)}${offsetSign}${offsetHours}:${offsetRemainder}`;
}

function formatLogValue(value: Exclude<RuntimeLogValue, undefined>): string {
  if (typeof value !== "string") return String(value);
  return /^[A-Za-z0-9._:@/-]+$/.test(value) ? value : JSON.stringify(value);
}

function sanitizeFields(
  fields: RuntimeLogFields,
): Record<string, Exclude<RuntimeLogValue, undefined>> {
  const sanitized: Record<string, Exclude<RuntimeLogValue, undefined>> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    sanitized[key] = typeof value === "string" ? (sanitizeLogText(value) ?? "") : value;
  }
  return sanitized;
}

function sanitizeLogText(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const sanitized = redactLogText(replaceControlCharacters(value)).replace(/\s+/g, " ").trim();
  return sanitized ? limitLogText(sanitized, MAX_LOG_TEXT_LENGTH) : undefined;
}

/** Scrubs paths and credentials, leaving response whitespace for single-line JSON encoding. */
function redactLogText(value: string): string {
  return value
    .replace(/(["'])(?:[A-Za-z]:\\|~?[\\/]).*?\1/g, "<path>")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "<url>")
    .replace(/(?:[A-Za-z]:\\|~?[\\/])(?:[^\s<>:"|?*]+[\\/])+[^\s<>:"|?*]*/g, "<path>")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer <redacted>")
    .replace(
      /\b(api[_-]?key|token|secret|password)["']?\s*[:=]\s*["']?[^\s,;"']+/gi,
      "$1=<redacted>",
    )
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "<redacted>");
}

function limitLogText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function replaceControlCharacters(value: string): string {
  return Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127 ? " " : character;
  }).join("");
}

function extractStackOrigin(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  for (const line of stack.split("\n").slice(1)) {
    const location = line.match(/(?:^|[\s(])([^/\\():]+\.[cm]?[jt]s):(\d+):(\d+)\)?$/);
    if (location) return `${location[1]}:${location[2]}:${location[3]}`;
  }
  return undefined;
}

async function ensurePrivateFile(logFile: string): Promise<void> {
  const handle = await open(logFile, "a", 0o600);
  await handle.close();
  await chmod(logFile, 0o600);
}

async function rotateLogFiles(logFile: string): Promise<void> {
  await removeIfExists(`${logFile}.${LOG_BACKUP_COUNT}`);
  for (let index = LOG_BACKUP_COUNT - 1; index >= 1; index -= 1) {
    await renameIfExists(`${logFile}.${index}`, `${logFile}.${index + 1}`);
  }
  await renameIfExists(logFile, `${logFile}.1`);
}

async function removeIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
}

async function renameIfExists(source: string, destination: string): Promise<void> {
  try {
    await rename(source, destination);
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function readString(record: Record<string, unknown> | null, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function readShortString(record: Record<string, unknown> | null, key: string): string | undefined {
  const value = readString(record, key);
  return value && value.length <= 100 ? value : undefined;
}

function readErrorCode(record: Record<string, unknown> | null): string | number | undefined {
  const code = record?.["code"];
  if (typeof code === "number" && Number.isFinite(code)) return code;
  return typeof code === "string" && code.length <= 100 ? code : undefined;
}

function errorType(value: unknown): string | undefined {
  if (value === null) return "null";
  return value === undefined ? undefined : typeof value;
}

function safeErrorCode(error: unknown): string {
  return readErrorCode(toRecord(error))?.toString() ?? "UNKNOWN";
}

function isMissingFile(error: unknown): boolean {
  return readErrorCode(toRecord(error)) === "ENOENT";
}
