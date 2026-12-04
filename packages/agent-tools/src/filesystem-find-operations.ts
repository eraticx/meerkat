import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import { createCommandEnvironment } from "./command-environment.js";
import { getRipgrepPath } from "./ripgrep.js";

const MAX_ERROR_BYTES = 8 * 1024;
/** Filesystem operations consumed by Pi's native find definition. */
export interface FileFindOperations {
  exists(path: string): boolean | Promise<boolean>;
  glob(
    pattern: string,
    directory: string,
    options: { ignore: string[]; limit: number },
  ): string[] | Promise<string[]>;
}

/**
 * Creates Pi find operations backed by the application-managed ripgrep binary.
 *
 * @param getSignal - Returns the abort signal scoped to the current native find invocation.
 * @returns Local operations backed by the application-managed ripgrep binary.
 */
export function createLocalFindOperations(
  getSignal: () => AbortSignal | undefined,
): FileFindOperations {
  return {
    exists: async (path) => Boolean(await stat(path).catch(() => null)),
    glob: async (pattern, directory, options) => {
      const limit = Math.max(1, Math.floor(options.limit));
      const signal = getSignal();
      signal?.throwIfAborted();
      return searchWithRipgrep(directory, pattern, options.ignore, limit, signal);
    },
  };
}

async function searchWithRipgrep(
  directory: string,
  pattern: string,
  ignore: readonly string[],
  limit: number,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const environment = await createCommandEnvironment(process.env);
  signal?.throwIfAborted();
  return new Promise((resolvePromise, rejectPromise) => {
    let child: ChildProcess;
    try {
      child = spawn(
        getRipgrepPath(),
        [
          "--no-config",
          "--files",
          "--hidden",
          `--glob=${normalizeFindGlobPattern(pattern)}`,
          ...ignore.map((ignored) => `--glob=!${ignored}`),
          ".",
        ],
        {
          cwd: directory,
          env: environment,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );
    } catch (error) {
      rejectPromise(toError(error));
      return;
    }

    const files: string[] = [];
    let stdout = "";
    let stderr = "";
    let settled = false;
    let stoppedAtLimit = false;

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");

    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const finish = (result: string[]) => {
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

    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      fail(error);
    });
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
        const file = normalizeRipgrepPath(stdout.slice(0, newline));
        stdout = stdout.slice(newline + 1);
        if (file) files.push(resolve(directory, file));
        if (files.length >= limit) {
          stoppedAtLimit = true;
          stop();
          return;
        }
        newline = stdout.indexOf("\n");
      }
    });
    child.on("close", (code) => {
      if (signal?.aborted) {
        fail(signal.reason ?? new Error("find 已取消。"));
        return;
      }
      if (stoppedAtLimit) {
        finish(files);
        return;
      }
      if (code !== 0 && code !== 1) {
        fail(new Error(stderr.trim() || `ripgrep 执行失败，退出码 ${String(code)}。`));
        return;
      }
      finish(files);
    });
  });
}

/** Aligns ripgrep glob matching with Pi 1.8's find pattern normalization for relative paths. */
function normalizeFindGlobPattern(pattern: string): string {
  const normalized = process.platform === "win32" ? pattern.replaceAll("\\", "/") : pattern;
  return normalized.replace(/^(?:\.\/)+/, "");
}

function normalizeRipgrepPath(path: string): string {
  return normalizePath(
    path
      .replace(/\r$/u, "")
      .replace(/^(?:\.[\\/])+/u, "")
      .replace(/^[\\/]+/u, ""),
  );
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/");
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
