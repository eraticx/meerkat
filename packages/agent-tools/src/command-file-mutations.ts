import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";

import { parseCommandPrefixes } from "./command-permission.js";
import { MAX_EDITABLE_TEXT_FILE_BYTES } from "./filesystem-text.js";
import type {
  NativeFileMutation,
  NativeFileMutationObserver,
  NativeFileToolFactories,
} from "./filesystem-native-contracts.js";
import { isSensitivePath } from "./path-safety.js";
import { requireContainedPath } from "./workspace-path.js";

const MAX_CAPTURE_FILES = 500;
const MAX_CAPTURE_ENTRIES = 5_000;
const MAX_CAPTURE_BYTES = 1_048_576;
const RM_EXECUTABLES = new Set(["rm", "/bin/rm", "/usr/bin/rm"]);
const RM_LONG_OPTIONS = new Set([
  "--force",
  "--interactive",
  "--interactive=never",
  "--interactive=once",
  "--interactive=always",
  "--recursive",
  "--dir",
  "--verbose",
  "--one-file-system",
  "--preserve-root",
  "--preserve-root=all",
  "--no-preserve-root",
]);

type UnavailableReason = NonNullable<NativeFileMutation["diffUnavailableReason"]>;

/** Host-supplied observer and public Pi queue; this module owns no Session state. */
export interface CommandFileMutationOptions {
  readonly onMutation: NativeFileMutationObserver;
  readonly withMutationQueue: NativeFileToolFactories["withMutationQueue"];
}

interface RemovalInput {
  readonly rootPath: string;
  readonly additionalRoots: readonly string[];
  readonly command: string;
  readonly cwd: string;
  readonly toolCallId: string;
  readonly signal?: AbortSignal;
}

interface RemovalSnapshot {
  readonly path: string;
  readonly before: string | undefined;
  readonly diffUnavailableReason?: UnavailableReason;
}

/**
 * Observes bounded, literal POSIX rm targets without changing command authorization or results.
 * @param input - Authorized command, canonical workspace boundary and explicit tool identity.
 * @param options - Persistence observer and the same public queue used by native file writes.
 * @param execute - Original streaming tool execution, including process shutdown on cancellation.
 * @returns The original result after verified deletions have been reported, even on command failure.
 * @throws Propagates cancellation, execution failures and observer persistence failures.
 */
export async function withCommandFileRemovals<T>(
  input: RemovalInput,
  options: CommandFileMutationOptions,
  execute: () => Promise<T>,
): Promise<T> {
  const targets = removalTargets(input.command);
  if (!targets) return execute();
  const paths = new Set<string>();
  const visited = new Set<string>();
  let captureTruncated = false;

  const visit = async (path: string, recursive: boolean): Promise<void> => {
    input.signal?.throwIfAborted();
    if (visited.has(path)) return;
    if (paths.size >= MAX_CAPTURE_FILES || visited.size >= MAX_CAPTURE_ENTRIES) {
      captureTruncated = true;
      return;
    }
    visited.add(path);
    try {
      requireContainedPath(input.rootPath, path, input.additionalRoots);
      if (isSensitivePath(path)) return;
      const info = await lstat(path);
      // Do not follow either the target or a symlinked ancestor, even with full access.
      if (info.isSymbolicLink() || (await realpath(path)) !== path) return;
      if (info.isFile()) paths.add(path);
      else if (recursive && info.isDirectory()) {
        const directory = await opendir(path);
        for await (const entry of directory) {
          await visit(join(path, entry.name), true);
          if (captureTruncated) break;
        }
      }
    } catch {
      // An unreadable or vanished candidate does not block the already-authorized command.
      input.signal?.throwIfAborted();
    }
  };
  for (const target of targets) {
    await visit(resolve(input.cwd, target.path), target.recursive);
    if (captureTruncated) break;
  }

  // A consistent ordering prevents deadlocks between commands sharing several target files.
  const orderedPaths = [...paths].sort();
  const withQueues = (index: number): Promise<T> => {
    const path = orderedPaths[index];
    return path === undefined
      ? executeObserved()
      : options.withMutationQueue(path, () => withQueues(index + 1));
  };
  const executeObserved = async (): Promise<T> => {
    const snapshots: RemovalSnapshot[] = [];
    let remainingBytes = MAX_CAPTURE_BYTES;
    for (const path of orderedPaths) {
      input.signal?.throwIfAborted();
      // Discovery may have waited for a native write. Recheck before reading any content.
      const info = await lstat(path).catch(() => null);
      if (!info?.isFile() || (await realpath(path).catch(() => null)) !== path) continue;
      const snapshot = await readRemovalSnapshot(path, remainingBytes);
      remainingBytes -= Buffer.byteLength(snapshot.before ?? "", "utf8");
      snapshots.push(snapshot);
    }
    try {
      input.signal?.throwIfAborted();
      return await execute();
    } finally {
      // The original executor drains/kills the process before its promise settles.
      for (const snapshot of snapshots) {
        if (!(await isMissing(snapshot.path))) continue;
        options.onMutation({
          ...snapshot,
          toolCallId: input.toolCallId,
          toolName: "bash",
          after: null,
          captureTruncated,
        });
      }
    }
  };
  return withQueues(0);
}

/** Rejects dynamic syntax and mixed commands so an unrelated program cannot be attributed to rm. */
function removalTargets(command: string): { path: string; recursive: boolean }[] | null {
  if (process.platform === "win32") return null;
  const commands = parseCommandPrefixes(command);
  if (!commands?.length) return null;
  const targets: { path: string; recursive: boolean }[] = [];
  for (const tokens of commands) {
    if (!RM_EXECUTABLES.has(tokens[0] ?? "")) return null;
    let operands = false;
    let recursive = false;
    const paths: string[] = [];
    for (const token of tokens.slice(1)) {
      if (!operands && token === "--") operands = true;
      else if (!operands && token.startsWith("-")) {
        if (token.startsWith("--")) {
          if (!RM_LONG_OPTIONS.has(token)) return null;
          recursive ||= token === "--recursive";
        } else {
          if (!/^-[dfiIrRvPW]+$/u.test(token)) return null;
          recursive ||= /[rR]/u.test(token);
        }
      } else {
        if (/[~$`{}!*?[\]\r\n]/u.test(token)) return null;
        paths.push(token);
      }
    }
    targets.push(...paths.map((path) => ({ path, recursive })));
  }
  return targets;
}

/** Reads at most the per-file and command budgets, retaining the existence fact if text is unavailable. */
async function readRemovalSnapshot(path: string, remainingBytes: number): Promise<RemovalSnapshot> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile()) return { path, before: undefined, diffUnavailableReason: "unreadable" };
      if (info.size > MAX_EDITABLE_TEXT_FILE_BYTES)
        return { path, before: undefined, diffUnavailableReason: "too-large" };
      if (info.size > remainingBytes)
        return { path, before: undefined, diffUnavailableReason: "capture-limit" };
      const maximum = Math.min(MAX_EDITABLE_TEXT_FILE_BYTES, remainingBytes);
      const bytes = Buffer.alloc(maximum + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > maximum) {
        return {
          path,
          before: undefined,
          diffUnavailableReason:
            maximum < MAX_EDITABLE_TEXT_FILE_BYTES ? "capture-limit" : "too-large",
        };
      }
      let before: string;
      try {
        before = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes.subarray(0, length),
        );
      } catch {
        return { path, before: undefined, diffUnavailableReason: "binary" };
      }
      if (before.includes("\0") || before.startsWith("%PDF-"))
        return { path, before: undefined, diffUnavailableReason: "binary" };
      return { path, before };
    } finally {
      await file.close();
    }
  } catch {
    return { path, before: undefined, diffUnavailableReason: "unreadable" };
  }
}

/** Permission errors are not evidence of deletion; a replaced parent file also makes the target absent. */
async function isMissing(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    return (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    );
  }
}
