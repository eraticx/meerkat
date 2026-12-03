import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { finished } from "node:stream/promises";

import {
  COMMAND_SHELL_LABEL,
  commandShellInvocation,
  createCommandEnvironment,
} from "./command-environment.js";

const MAX_PREVIEW_BYTES = 50 * 1024;
const MAX_PREVIEW_LINES = 2_000;
const MAX_LIVE_OUTPUT_BYTES = 50 * 1024;
const STREAM_UPDATE_INTERVAL_MS = 500;
const OUTPUT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const OUTPUT_CLEANUP_INTERVAL_MS = 60 * 60 * 1_000;

export type CommandStatus = "running" | "completed" | "timed-out" | "cancelled";

/** Structured command result shared by preliminary and final tool output. */
export interface CommandResult {
  cwd: string;
  status: Exclude<CommandStatus, "running">;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  output: string;
  truncated: boolean;
  outputPath?: string;
}

/** Inputs required to execute a command and retain its optional full output. */
export interface CommandExecutionOptions {
  command: string;
  cwd: string;
  displayCwd: string;
  timeoutMs: number;
  abortSignal?: AbortSignal;
  outputDirectory?: string;
}

/**
 * Executes one command with non-interactive stdin, bounded in-memory output and live previews.
 *
 * @param options - Command, canonical working directory, timeout, cancellation and output storage.
 * @returns An async iterable of cumulative text previews followed by one structured final result.
 * @throws When the Shell cannot start or output storage cannot be prepared.
 */
export async function* executeWorkspaceCommand(
  options: CommandExecutionOptions,
): AsyncGenerator<string | CommandResult, void, void> {
  options.abortSignal?.throwIfAborted();
  const running = await startCommand(options);
  try {
    for await (const value of running.queue) {
      yield value;
    }
    await running.completion;
  } catch (error) {
    await running.completion.catch(() => undefined);
    throw error;
  } finally {
    await running.cancel();
  }
}

interface RunningCommand {
  queue: AsyncQueue<string | CommandResult>;
  completion: Promise<void>;
  cancel: () => Promise<void>;
}

async function startCommand(options: CommandExecutionOptions): Promise<RunningCommand> {
  const queue = new AsyncQueue<string | CommandResult>();
  const environment = await createCommandEnvironment(process.env);
  const invocation = commandShellInvocation(options.command);
  const outputFile = options.outputDirectory
    ? await createOutputFile(options.outputDirectory)
    : undefined;
  let child: ChildProcess;
  try {
    child = spawn(invocation.file, invocation.arguments, {
      cwd: options.cwd,
      env: environment,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (error) {
    await closeOutputFile(outputFile?.stream);
    await removeOutputFile(outputFile?.path);
    throw error;
  }
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");

  let settled = false;
  let stopStatus: Exclude<CommandStatus, "running"> | undefined;
  let termination: Promise<void> | undefined;
  let updateTimer: NodeJS.Timeout | undefined;
  let timeoutTimer: NodeJS.Timeout | undefined;
  let liveOutput = "";
  let lastPublishedLiveOutput = "";
  let liveOutputTruncated = false;
  let totalBytes = 0;
  let lineBreakCount = 0;
  const combined = new TextTail(MAX_PREVIEW_BYTES * 2);
  let outputFileUsable = outputFile !== undefined;
  let outputBackpressured = false;

  const disableOutputFile = () => {
    outputFileUsable = false;
    if (outputBackpressured) {
      outputBackpressured = false;
      child.stdout?.resume();
      child.stderr?.resume();
    }
  };

  const completion = new Promise<void>((resolve, reject) => {
    const clearExecutionState = () => {
      if (updateTimer) clearTimeout(updateTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (options.abortSignal) options.abortSignal.removeEventListener("abort", onAbort);
    };

    const fail = async (error: unknown) => {
      if (settled) return;
      settled = true;
      clearExecutionState();
      termination ??= terminateProcessTree(child);
      await termination.catch(() => undefined);
      await closeOutputFile(outputFile?.stream);
      await removeOutputFile(outputFile?.path);
      queue.fail(error);
      reject(error);
    };

    const finish = async (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearExecutionState();
      try {
        if (termination) await termination;
        await closeOutputFile(outputFile?.stream);

        const preview = tailOutput(combined.text(), MAX_PREVIEW_LINES, MAX_PREVIEW_BYTES);
        const outputLineCount = totalBytes === 0 ? 0 : lineBreakCount + 1;
        const truncated =
          totalBytes > MAX_PREVIEW_BYTES || outputLineCount > MAX_PREVIEW_LINES || preview.cut;
        const keepOutputFile = truncated && outputFileUsable && outputFile !== undefined;
        if (!keepOutputFile) await removeOutputFile(outputFile?.path);

        if (lastPublishedLiveOutput !== liveOutput && liveOutput.length > 0) {
          queue.push(liveOutput);
        }

        let output = preview.text || "(no output)";
        if (truncated) {
          const storageNotice =
            outputFile?.path && outputFileUsable
              ? `完整输出已保存到：${outputFile.path}`
              : "完整输出未能保存，仅保留末尾预览。";
          output = `...输出已截断...\n\n${storageNotice}\n\n${output}`;
        }
        if (stopStatus === "timed-out") {
          output += `\n\n命令超过 ${String(options.timeoutMs)} 毫秒后被终止；若命令预计需要更长时间，请增加 timeout_ms。`;
        } else if (stopStatus === "cancelled") {
          output += "\n\n命令已被取消。";
        }

        queue.push({
          cwd: options.displayCwd,
          status: stopStatus ?? "completed",
          exitCode,
          signal,
          output,
          truncated,
          ...(keepOutputFile && outputFile?.path ? { outputPath: outputFile.path } : {}),
        });
        queue.close();
        resolve();
      } catch (error) {
        await closeOutputFile(outputFile?.stream);
        await removeOutputFile(outputFile?.path);
        queue.fail(error);
        reject(error);
      }
    };

    const requestStop = (status: Exclude<CommandStatus, "running">): Promise<void> => {
      if (settled || child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve();
      }
      stopStatus ??= status;
      termination ??= terminateProcessTree(child);
      return termination;
    };

    const onAbort = () => {
      void requestStop("cancelled");
    };

    const publishLiveOutput = () => {
      updateTimer = undefined;
      if (liveOutput.length === 0 || liveOutput === lastPublishedLiveOutput) return;
      lastPublishedLiveOutput = liveOutput;
      queue.push(liveOutput);
    };

    const scheduleLiveOutput = () => {
      if (!updateTimer && liveOutput !== lastPublishedLiveOutput) {
        updateTimer = setTimeout(publishLiveOutput, STREAM_UPDATE_INTERVAL_MS);
      }
    };

    const appendOutput = (chunk: string) => {
      totalBytes += Buffer.byteLength(chunk, "utf8");
      lineBreakCount += (chunk.match(/\n/g) ?? []).length;
      combined.append(chunk);
      if (!liveOutputTruncated) {
        const remaining = MAX_LIVE_OUTPUT_BYTES - Buffer.byteLength(liveOutput, "utf8");
        const prefix = takeUtf8Prefix(chunk, Math.max(0, remaining));
        liveOutput += prefix;
        if (prefix.length < chunk.length) {
          liveOutputTruncated = true;
          liveOutput += "\n\n[实时输出已达到预览上限]";
        }
        scheduleLiveOutput();
      }
      if (outputFile?.stream && outputFileUsable) {
        try {
          if (!outputFile.stream.write(chunk, "utf8") && !outputBackpressured) {
            outputBackpressured = true;
            child.stdout?.pause();
            child.stderr?.pause();
            outputFile.stream.once("drain", () => {
              outputBackpressured = false;
              child.stdout?.resume();
              child.stderr?.resume();
            });
          }
        } catch {
          disableOutputFile();
        }
      }
    };

    const onChildError = (error: Error) => {
      void fail(error);
    };
    const onChildClose = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      void finish(exitCode, signal).catch(onChildError);
    };

    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);
    child.once("error", onChildError);
    child.once("close", onChildClose);
    outputFile?.stream.once("error", disableOutputFile);
    child.stdout?.once("error", onChildError);
    child.stderr?.once("error", onChildError);
    options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    if (options.abortSignal?.aborted) onAbort();

    timeoutTimer = setTimeout(() => {
      void requestStop("timed-out");
    }, options.timeoutMs);
  });

  return {
    queue,
    completion,
    cancel: async () => {
      if (!settled && child.exitCode === null && child.signalCode === null) {
        stopStatus ??= "cancelled";
        termination ??= terminateProcessTree(child);
      }
      await completion.catch(() => undefined);
    },
  };
}

async function terminateProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("close", () => resolve());
      killer.once("error", () => resolve());
    });
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // The process may have exited between the group and child kill attempts.
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    if (child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // The process may have exited while the grace period elapsed.
      }
    }
  }
}

interface OutputFile {
  path: string;
  stream: WriteStream;
}

const outputCleanup = new Map<string, Promise<void>>();
const lastOutputCleanup = new Map<string, number>();

async function createOutputFile(directory: string): Promise<OutputFile> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let cleanup = outputCleanup.get(directory);
  const now = Date.now();
  if (!cleanup && now - (lastOutputCleanup.get(directory) ?? 0) >= OUTPUT_CLEANUP_INTERVAL_MS) {
    lastOutputCleanup.set(directory, now);
    cleanup = cleanupCommandOutputDirectory(directory).catch(() => undefined);
    outputCleanup.set(directory, cleanup);
  }
  if (cleanup) {
    await cleanup;
    if (outputCleanup.get(directory) === cleanup) outputCleanup.delete(directory);
  }
  const path = join(directory, `bash-${Date.now()}-${randomUUID().replaceAll("-", "")}.log`);
  return { path, stream: createWriteStream(path, { flags: "wx", mode: 0o600 }) };
}

/**
 * Removes retained command output files older than the shared seven-day retention period.
 *
 * @param directory - Host-owned output directory to inspect without traversing child directories.
 * @returns A promise resolved after eligible files are removed or skipped when inaccessible.
 */
export async function cleanupCommandOutputDirectory(directory: string): Promise<void> {
  const cutoff = Date.now() - OUTPUT_RETENTION_MS;
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries
      .filter(
        (entry) => entry.isFile() && entry.name.startsWith("bash-") && entry.name.endsWith(".log"),
      )
      .map(async (entry) => {
        const path = join(directory, entry.name);
        const details = await stat(path).catch(() => undefined);
        if (details && details.mtimeMs < cutoff) {
          await rm(path, { force: true }).catch(() => undefined);
        }
      }),
  );
}

async function closeOutputFile(stream: WriteStream | undefined): Promise<void> {
  if (!stream || stream.closed || stream.destroyed) return;
  stream.end();
  await finished(stream).catch(() => undefined);
}

async function removeOutputFile(path: string | undefined): Promise<void> {
  if (path) await rm(path, { force: true }).catch(() => undefined);
}

class TextTail {
  private readonly chunks: string[] = [];
  private bytes = 0;

  public constructor(private readonly maxBytes: number) {}

  public append(value: string): void {
    this.chunks.push(value);
    this.bytes += Buffer.byteLength(value, "utf8");
    while (this.bytes > this.maxBytes && this.chunks.length > 1) {
      const removed = this.chunks.shift() ?? "";
      this.bytes -= Buffer.byteLength(removed, "utf8");
    }
  }

  public text(): string {
    return takeUtf8Suffix(this.chunks.join(""), this.maxBytes);
  }
}

function tailOutput(
  value: string,
  maxLines: number,
  maxBytes: number,
): { text: string; cut: boolean } {
  const lines = value.split("\n");
  if (lines.length <= maxLines && Buffer.byteLength(value, "utf8") <= maxBytes) {
    return { text: value, cut: false };
  }
  const output: string[] = [];
  let bytes = 0;
  for (let index = lines.length - 1; index >= 0 && output.length < maxLines; index -= 1) {
    const line = lines[index] ?? "";
    const size = Buffer.byteLength(line, "utf8") + (output.length > 0 ? 1 : 0);
    if (bytes + size > maxBytes) {
      if (output.length === 0) output.unshift(takeUtf8Suffix(line, maxBytes));
      break;
    }
    output.unshift(line);
    bytes += size;
  }
  return { text: output.join("\n"), cut: true };
}

function takeUtf8Prefix(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let bytes = 0;
  let output = "";
  for (const character of value) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > maxBytes) break;
    output += character;
    bytes += size;
  }
  return output;
}

function takeUtf8Suffix(value: string, maxBytes: number): string {
  const buffer = Buffer.from(value, "utf8");
  if (buffer.length <= maxBytes) return value;
  let start = buffer.length - maxBytes;
  while (start < buffer.length) {
    const byte = buffer[start];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    start += 1;
  }
  return buffer.subarray(start).toString("utf8");
}

class AsyncQueue<T> implements AsyncIterable<T>, AsyncIterator<T> {
  private readonly values: T[] = [];
  private readonly waiters: Array<{
    resolve: (result: IteratorResult<T>) => void;
    reject: (error: unknown) => void;
  }> = [];
  private closed = false;
  private error: unknown;

  public push(value: T): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({ value, done: false });
    } else if (!this.closed) {
      this.values.push(value);
    }
  }

  public close(): void {
    this.closed = true;
    while (this.waiters.length > 0) this.waiters.shift()?.resolve({ value: undefined, done: true });
  }

  public fail(error: unknown): void {
    this.closed = true;
    this.error = error;
    while (this.waiters.length > 0) this.waiters.shift()?.reject(error);
  }

  public next(): Promise<IteratorResult<T>> {
    const value = this.values.shift();
    if (value !== undefined) return Promise.resolve({ value, done: false });
    if (this.error !== undefined) return Promise.reject(this.error);
    if (this.closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  public [Symbol.asyncIterator](): AsyncIterator<T> {
    return this;
  }
}

export { COMMAND_SHELL_LABEL };
