import type { ZodError } from "zod";
import {
  filesystemErrorCode,
  openRuntimeLogFile,
  rotateRuntimeLogFiles,
  type RuntimeLogFile,
} from "./logging/file.js";
import { RuntimeLogFallback, type LogFault } from "./logging/fallback.js";
import {
  encodeLogRecord,
  truncateLogString,
  type RuntimeLogFields,
  type RuntimeLogLevel,
} from "./logging/record.js";

const MAX_LOG_FILE_BYTES = 30 * 1024 * 1024;
const MAX_QUEUE_BYTES = 3 * 1024 * 1024;
const MAX_QUEUE_RECORDS = 256;
const MAX_BATCH_BYTES = 64 * 1024;
const MAX_ZOD_ERROR_MESSAGE_BYTES = 8 * 1024;
const RETRY_INTERVAL_MS = 2_000;
const LOG_CLOSE_TIMEOUT_MS = 200;

const QUEUE_FULL = { reason: "queue_full" } as const;
type QueueItem = { line: Buffer; level: RuntimeLogLevel };

let activeWriter: RuntimeLogWriter | undefined;

/** Caller-owned summaries. Event names and fields must exclude secrets and raw input or output. */
export interface RuntimeLogger {
  readonly info: (event: string, fields?: RuntimeLogFields) => void;
  readonly warn: (event: string, fields?: RuntimeLogFields) => void;
  readonly error: (event: string, fields?: RuntimeLogFields) => void;
}

/**
 * Creates the process-wide writer. The first record schedules file preparation asynchronously.
 * @param logFile Absolute path for the active log in this Backend's data directory.
 * @param managedSidecar Whether the Desktop host owns the stderr status channel.
 */
export function initializeRuntimeLogging(logFile: string, managedSidecar: boolean): void {
  activeWriter ??= new RuntimeLogWriter(logFile, managedSidecar);
}

/** After the READY frame, the hosted Backend uses stderr only for log fallback notices. */
export function markRuntimeLoggingReady(): void {
  activeWriter?.markReady();
}

/** Stops accepting records and gives both the file drain and close operations up to 200 ms. */
export async function closeRuntimeLogging(): Promise<void> {
  const writer = activeWriter;
  activeWriter = undefined;
  await writer?.close();
}

/**
 * 提取 ZodError 的日志诊断字段，保留 issue 数量、前八个错误码及有界截断后的 message。
 * @param error 捕获到的 Zod 校验异常。
 * @returns 可直接并入运行日志的结构化字段；长消息受编码字节上限约束，避免单行日志丢字段。
 */
export function zodErrorLogFields(error: ZodError): RuntimeLogFields {
  return {
    issueCount: error.issues.length,
    issueCodes: error.issues.slice(0, 8).map(({ code }) => code),
    errorMessage: truncateLogString(error.message, MAX_ZOD_ERROR_MESSAGE_BYTES),
  };
}

/**
 * @param module Stable module name included in every record.
 * @returns A logger that accepts fixed event names and caller-selected diagnostic metadata.
 */
export function getLogger(module: string): RuntimeLogger {
  const write = (level: RuntimeLogLevel, event: string, fields: RuntimeLogFields = {}) => {
    try {
      activeWriter?.write(level, module, event, fields);
    } catch {
      // Diagnostics must never fail the owning operation.
    }
  };
  return {
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
    error: (event, fields) => write("error", event, fields),
  };
}

/** A single worker owns the active handle and keeps in-flight records charged to the queue. */
class RuntimeLogWriter {
  private readonly fallback: RuntimeLogFallback;
  private readonly queue: QueueItem[] = [];
  private readonly deadline = new AbortController();
  private queuedBytes = 0;
  private inFlightCount = 0;
  private worker: Promise<void> | undefined;
  private file: RuntimeLogFile | undefined;
  private retryAt = 0;
  private closing = false;

  public constructor(
    private readonly logFile: string,
    managedSidecar: boolean,
  ) {
    this.fallback = new RuntimeLogFallback(managedSidecar);
  }

  public markReady(): void {
    this.fallback.markReady();
  }

  /** Admissions during saturation or cooldown skip encoding except for sampled errors. */
  public write(
    level: RuntimeLogLevel,
    module: string,
    event: string,
    fields: RuntimeLogFields,
  ): void {
    if (this.closing) return;
    const cooling = performance.now() < this.retryAt;
    const full = this.queue.length >= MAX_QUEUE_RECORDS;
    const terminalError = level === "error" && this.fallback.wantsTerminalError();
    const selectedError = level === "error" && this.fallback.wantsDiagnostic();
    if (cooling || full) {
      const sample =
        terminalError || selectedError ? encodeLogRecord(level, module, event, fields) : undefined;
      if (terminalError && sample) this.fallback.terminalError(sample);
      this.fallback.loss(
        1,
        0,
        cooling ? undefined : QUEUE_FULL,
        selectedError ? sample : undefined,
      );
      return;
    }

    const line = encodeLogRecord(level, module, event, fields);
    if (terminalError) this.fallback.terminalError(line);
    if (this.queuedBytes + line.byteLength > MAX_QUEUE_BYTES) {
      this.fallback.loss(1, 0, QUEUE_FULL, selectedError ? line : undefined);
      return;
    }
    this.enqueue({ level, line });
  }

  /** Waits for the serial worker and handle close under one deadline. */
  public async close(): Promise<void> {
    this.closing = true;
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.finish(),
        new Promise<void>((resolve) => {
          timeout = setTimeout(() => {
            this.deadline.abort();
            this.discardQueue({ reason: "shutdown_timeout" });
            resolve();
          }, LOG_CLOSE_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      this.fallback.close();
    }
  }

  private enqueue(item: QueueItem): void {
    this.queue.push(item);
    this.queuedBytes += item.line.byteLength;
    this.schedule();
  }

  private schedule(): void {
    if (this.worker) return;
    this.worker = Promise.resolve()
      .then(() => this.drain())
      .finally(() => {
        this.worker = undefined;
        if (this.queue.length && !this.deadline.signal.aborted) this.schedule();
      });
  }

  private async drain(): Promise<void> {
    const signal = this.deadline.signal;
    while (this.queue.length && !signal.aborted) {
      let stage: "open" | "rotate" | "append" = "open";
      try {
        this.file ??= await openRuntimeLogFile(this.logFile, signal);
        signal.throwIfAborted();
        const next = this.queue[0];
        if (!next) return;
        if (
          this.file.size + separatorBytes(this.file) + next.line.byteLength >
          MAX_LOG_FILE_BYTES
        ) {
          stage = "rotate";
          await this.closeFile();
          await rotateRuntimeLogFiles(this.logFile, signal);
          this.file = await openRuntimeLogFile(this.logFile, signal);
        }
        signal.throwIfAborted();
        stage = "append";
        const payload = this.prepareBatch(this.file);
        await appendBatch(this.file, payload, signal);
        if (signal.aborted) return;
        this.commitBatch();
        const recovery = this.fallback.recover(this.queue.length === 0);
        if (recovery) {
          // The successful batch freed room for one bounded summary at the tail of the queue.
          this.enqueue({
            level: "info",
            line: encodeLogRecord("info", "logging", "Runtime log writing recovered", recovery),
          });
        }
      } catch (error) {
        if (signal.aborted) return;
        const retryAt = performance.now() + RETRY_INTERVAL_MS;
        this.retryAt = Infinity;
        this.discardQueue({ reason: stage, code: filesystemErrorCode(error) });
        await this.closeFile().catch(() => undefined);
        this.retryAt = retryAt;
        return;
      }
    }
  }

  private prepareBatch(file: RuntimeLogFile): Buffer {
    const separator = separatorBytes(file);
    const limit = Math.min(MAX_BATCH_BYTES, MAX_LOG_FILE_BYTES - file.size);
    let bytes = separator;
    let count = 0;
    for (const item of this.queue) {
      if (bytes + item.line.byteLength > limit) break;
      bytes += item.line.byteLength;
      count++;
    }
    const first = this.queue[0];
    if (!first || count === 0) throw new Error("Runtime log batch did not fit.");
    if (count === 1 && separator === 0) {
      this.inFlightCount = 1;
      return first.line;
    }

    const payload = Buffer.allocUnsafe(bytes);
    if (separator) payload[0] = 0x0a;
    let offset = separator;
    for (const { line } of this.queue) {
      if (offset === bytes) break;
      offset += line.copy(payload, offset);
    }
    this.inFlightCount = count;
    return payload;
  }

  private commitBatch(): void {
    for (const item of this.queue.splice(0, this.inFlightCount)) {
      this.queuedBytes -= item.line.byteLength;
    }
    this.inFlightCount = 0;
  }

  private discardQueue(fault: LogFault): void {
    const sample = this.fallback.wantsDiagnostic()
      ? this.queue.find(({ level }) => level === "error")?.line
      : undefined;
    this.fallback.loss(this.queue.length - this.inFlightCount, this.inFlightCount, fault, sample);
    this.queue.length = 0;
    this.queuedBytes = 0;
    this.inFlightCount = 0;
  }

  private async finish(): Promise<void> {
    while (this.worker) await this.worker;
    await this.closeFile().catch(() => undefined);
  }

  private async closeFile(): Promise<void> {
    const file = this.file;
    this.file = undefined;
    await file?.handle.close();
  }
}

function separatorBytes(file: RuntimeLogFile): number {
  return file.needsSeparator ? 1 : 0;
}

/** Advances only across acknowledged bytes and leaves an uncertain batch for fault accounting. */
async function appendBatch(
  file: RuntimeLogFile,
  payload: Buffer,
  signal: AbortSignal,
): Promise<void> {
  let offset = 0;
  while (offset < payload.byteLength) {
    signal.throwIfAborted();
    const { bytesWritten } = await file.handle.write(
      payload,
      offset,
      payload.byteLength - offset,
      null,
    );
    if (bytesWritten <= 0) throw new Error("Runtime log write made no progress.");
    offset += bytesWritten;
    file.size += bytesWritten;
  }
  file.needsSeparator = false;
}
