import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { createCommandEnvironment } from "./command-environment.js";
import { isSensitivePath } from "./path-safety.js";
import { getRipgrepPath } from "./ripgrep.js";

const MAX_ERROR_BYTES = 8 * 1024;

/** 单个文件的匹配计数项。 */
export interface GrepCountItem {
  readonly path: string;
  readonly count: number;
}

/** 计数模式搜索结果。 */
export interface GrepCountSearchResult {
  readonly results: readonly GrepCountItem[];
  readonly totalMatches: number;
  readonly truncated: boolean;
}

export interface SearchCountFilesOptions {
  readonly target: string;
  readonly pattern: string;
  readonly glob: string | undefined;
  readonly ignoreCase: boolean;
  readonly literal: boolean;
  readonly limit: number;
  readonly abortSignal: AbortSignal | undefined;
  readonly excludeGlobs: readonly string[];
}

/**
 * Counts content matches with the application-managed ripgrep executable.
 *
 * @param options - Search target, native grep options, limit, cancellation and exclusions.
 * @returns File-level counts, total observed matches and whether the file limit was reached.
 */
export async function searchCountFiles(
  options: SearchCountFilesOptions,
): Promise<GrepCountSearchResult> {
  options.abortSignal?.throwIfAborted();
  const targetStats = await stat(options.target);
  if (!targetStats.isDirectory() && !targetStats.isFile()) {
    throw new Error("搜索目标不是文件或目录。");
  }
  const cwd = targetStats.isDirectory() ? options.target : dirname(options.target);
  const searchPath = targetStats.isDirectory() ? "." : basename(options.target);
  const environment = await createCommandEnvironment(process.env);
  const arguments_ = [
    "--no-config",
    "--count-matches",
    "--hidden",
    "--no-messages",
    ...(options.ignoreCase ? ["--ignore-case"] : []),
    ...(options.literal ? ["--fixed-strings"] : []),
    ...(options.glob ? [`--glob=${options.glob}`] : []),
    ...options.excludeGlobs.map((glob) => `--glob=${glob}`),
    "--glob=!**/.git/**",
    "--",
    options.pattern,
    searchPath,
  ];

  return new Promise((resolvePromise, rejectPromise) => {
    let child: ChildProcess;
    try {
      child = spawn(getRipgrepPath(), arguments_, {
        cwd,
        env: environment,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      rejectPromise(error);
      return;
    }

    const results: GrepCountItem[] = [];
    let settled = false;
    let stoppedAtLimit = false;
    let totalMatches = 0;
    let stdout = "";
    let stderr = "";
    const cleanup = () => options.abortSignal?.removeEventListener("abort", onAbort);
    const finish = (result: GrepCountSearchResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(result);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(toError(error));
    };
    const stop = () => {
      if (!child.killed) child.kill();
    };
    const onAbort = () => stop();

    if (options.abortSignal?.aborted) onAbort();
    else options.abortSignal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", fail);
    child.stderr?.setEncoding("utf8");
    child.stdout?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (Buffer.byteLength(stderr, "utf8") < MAX_ERROR_BYTES) {
        stderr = Buffer.from(`${stderr}${chunk}`, "utf8").subarray(0, MAX_ERROR_BYTES).toString();
      }
    });
    child.stdout?.on("data", (chunk: string) => {
      if (stoppedAtLimit) return;
      stdout += chunk;
      let newline = stdout.indexOf("\n");
      while (newline >= 0) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (line) {
          const lastColon = line.lastIndexOf(":");
          if (lastColon > 0) {
            const rawPath = line.slice(0, lastColon);
            const count = Number.parseInt(line.slice(lastColon + 1), 10);
            const absolutePath = resolve(cwd, rawPath);
            if (
              Number.isSafeInteger(count) &&
              count > 0 &&
              (!options.excludeGlobs.length || !isSensitivePath(absolutePath))
            ) {
              totalMatches += count;
              results.push({ path: absolutePath, count });
              if (results.length >= options.limit) {
                stoppedAtLimit = true;
                stop();
                return;
              }
            }
          }
        }
        newline = stdout.indexOf("\n");
      }
    });
    child.on("close", (code) => {
      if (options.abortSignal?.aborted) {
        fail(options.abortSignal.reason ?? new Error("grep 已取消。"));
        return;
      }
      if (stoppedAtLimit) {
        finish({ results, totalMatches, truncated: true });
        return;
      }
      if (code === 2 && isInvalidPattern(stderr)) {
        fail(new Error(stderr.trim() || "pattern 不是有效的 ripgrep 正则表达式。"));
        return;
      }
      if (code !== 0 && code !== 1) {
        fail(new Error(stderr.trim() || `ripgrep 执行失败，退出码 ${String(code)}。`));
        return;
      }
      finish({ results, totalMatches, truncated: false });
    });
  });
}

function isInvalidPattern(stderr: string): boolean {
  return stderr.includes("regex parse error") || stderr.includes("error parsing regex");
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
