import { execFile } from "node:child_process";
import { lstat, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import type {
  ProjectChange,
  ProjectChangeKind,
  ProjectChanges,
  ProjectFileDiff,
} from "@meerkat/protocol";

const execFileAsync = promisify(execFile);
const MAX_GIT_OUTPUT_BYTES = 8 * 1_024 * 1_024;
const GIT_TIMEOUT_MS = 5_000;

interface GitStatusChange extends ProjectChange {
  readonly isUntracked: boolean;
}

interface LineStats {
  readonly additions: number | null;
  readonly deletions: number | null;
}

/** Signals that a requested file is no longer part of the current Git changes. */
export class ProjectChangeNotFoundError extends Error {}

/** Signals that a single file diff exceeds the review response limit. */
export class ProjectDiffTooLargeError extends Error {}

/**
 * Reads the checked-out branch without invoking a command shell.
 *
 * @param rootPath - Canonical project directory used as the Git working tree.
 * @returns The branch name, or null for non-Git directories, detached HEAD or Git failure.
 */
export async function readGitBranch(rootPath: string): Promise<string | null> {
  const stdout = await runOptionalGit(rootPath, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return stdout?.trim() || null;
}

/**
 * Reads all uncommitted changes under one approved project root.
 *
 * @param rootPath - Canonical project directory used as the review boundary.
 * @returns Repository state, current branch, aggregate counts and changed files.
 */
export async function readProjectChanges(rootPath: string): Promise<ProjectChanges> {
  if (!(await isGitWorkTree(rootPath))) {
    return emptyProjectChanges();
  }

  const [branch, headOutput, statusOutput, remoteOutput, upstreamOutput] = await Promise.all([
    readGitBranch(rootPath),
    runOptionalGit(rootPath, ["rev-parse", "--verify", "HEAD"]),
    runGit(rootPath, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--", "."]),
    runOptionalGit(rootPath, ["remote"]),
    runOptionalGit(rootPath, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
  ]);
  const hasHead = headOutput !== null;
  const remotes = parseRemotes(remoteOutput);
  const upstream = upstreamOutput?.trim() || null;
  const upstreamRemote = upstream ? findUpstreamRemote(upstream, remotes) : null;
  const divergence = upstream
    ? parseDivergence(
        await runOptionalGit(rootPath, [
          "rev-list",
          "--left-right",
          "--count",
          `HEAD...${upstream}`,
        ]),
      )
    : null;
  const changes = parseGitStatus(statusOutput);
  const trackedStats = hasHead
    ? parseNumstat(
        await runGit(rootPath, [
          "diff",
          "--numstat",
          "-z",
          "--find-renames",
          "--relative",
          "HEAD",
          "--",
          ".",
        ]),
      )
    : new Map<string, LineStats>();

  const files: ProjectChange[] = [];
  for (const change of changes) {
    const stats =
      change.isUntracked || !hasHead
        ? await readNewFileStats(rootPath, change.path)
        : (trackedStats.get(change.path) ?? { additions: null, deletions: null });
    files.push({
      path: change.path,
      previousPath: change.previousPath,
      kind: change.kind,
      additions: stats.additions,
      deletions: stats.deletions,
      staged: change.staged,
      unstaged: change.unstaged,
    });
  }

  return {
    isGitRepository: true,
    hasHead,
    branch,
    remotes,
    upstream,
    upstreamRemote,
    ahead: divergence?.ahead ?? null,
    behind: divergence?.behind ?? null,
    hasStagedChanges: files.some((file) => file.staged),
    hasUnstagedChanges: files.some((file) => file.unstaged),
    additions: files.reduce((total, file) => total + (file.additions ?? 0), 0),
    deletions: files.reduce((total, file) => total + (file.deletions ?? 0), 0),
    files,
  };
}

/**
 * Reads a unified diff for one currently changed file.
 *
 * @param rootPath - Canonical project directory used as the review boundary.
 * @param path - Workspace-relative path returned by the changes endpoint.
 * @returns A bounded text or binary diff for read-only rendering.
 * @throws {ProjectChangeNotFoundError} When the path is not currently changed.
 * @throws {ProjectDiffTooLargeError} When the generated patch exceeds 8 MiB.
 */
export async function readProjectFileDiff(
  rootPath: string,
  path: string,
): Promise<ProjectFileDiff> {
  if (!(await isGitWorkTree(rootPath))) {
    throw new ProjectChangeNotFoundError();
  }

  const hasHead = (await runOptionalGit(rootPath, ["rev-parse", "--verify", "HEAD"])) !== null;
  const statusOutput = await runGit(rootPath, [
    "status",
    "--porcelain=v2",
    "-z",
    "--untracked-files=all",
    "--",
    ".",
  ]);
  const change = parseGitStatus(statusOutput).find((candidate) => candidate.path === path);
  if (!change) {
    throw new ProjectChangeNotFoundError();
  }

  if (change.isUntracked || !hasHead) {
    return createNewFileDiff(rootPath, path);
  }

  const paths = change.previousPath ? [change.previousPath, change.path] : [change.path];
  let patch: string;
  try {
    patch = await runGit(rootPath, [
      "diff",
      "--no-ext-diff",
      "--no-color",
      "--unified=3",
      "--find-renames",
      "--relative",
      "HEAD",
      "--",
      ...paths,
    ]);
  } catch (error) {
    if (isMaxBufferError(error)) {
      throw new ProjectDiffTooLargeError();
    }
    throw error;
  }
  return {
    path,
    patch,
    binary: patch.includes("Binary files ") || patch.includes("GIT binary patch"),
  };
}

async function isGitWorkTree(rootPath: string): Promise<boolean> {
  const stdout = await runOptionalGit(rootPath, ["rev-parse", "--is-inside-work-tree"]);
  return stdout?.trim() === "true";
}

function emptyProjectChanges(): ProjectChanges {
  return {
    isGitRepository: false,
    hasHead: false,
    branch: null,
    remotes: [],
    upstream: null,
    upstreamRemote: null,
    ahead: null,
    behind: null,
    hasStagedChanges: false,
    hasUnstagedChanges: false,
    additions: 0,
    deletions: 0,
    files: [],
  };
}

function parseGitStatus(output: string): GitStatusChange[] {
  const records = output.split("\0");
  const changes: GitStatusChange[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;

    if (record.startsWith("? ")) {
      const path = toProjectPath(record.slice(2));
      if (path) changes.push(toStatusChange(path, null, "??", true));
      continue;
    }
    if (record.startsWith("1 ")) {
      const parsed = splitStatusRecord(record, 8);
      const path = parsed ? toProjectPath(parsed.path) : null;
      if (parsed && path) {
        changes.push(toStatusChange(path, null, parsed.fields[1] ?? "", false));
      }
      continue;
    }
    if (record.startsWith("2 ")) {
      const parsed = splitStatusRecord(record, 9);
      const previousPath = toProjectPath(records[index + 1] ?? "");
      index += 1;
      if (parsed) {
        const path = toProjectPath(parsed.path);
        if (path) {
          changes.push(toStatusChange(path, previousPath, parsed.fields[1] ?? "", false));
        }
      }
      continue;
    }
    if (record.startsWith("u ")) {
      const parsed = splitStatusRecord(record, 10);
      const path = parsed ? toProjectPath(parsed.path) : null;
      if (path) changes.push(toStatusChange(path, null, "UU", false));
    }
  }
  return changes;
}

function toProjectPath(path: string): string | null {
  if (!path || path.startsWith("/") || path.split(/[\\/]/).includes("..")) return null;
  return path;
}

function splitStatusRecord(
  record: string,
  fieldCount: number,
): { fields: string[]; path: string } | null {
  const fields: string[] = [];
  let remainder = record;
  for (let index = 0; index < fieldCount; index += 1) {
    const separator = remainder.indexOf(" ");
    if (separator < 0) return null;
    fields.push(remainder.slice(0, separator));
    remainder = remainder.slice(separator + 1);
  }
  return remainder ? { fields, path: remainder } : null;
}

function toStatusChange(
  path: string,
  previousPath: string | null,
  xy: string,
  isUntracked: boolean,
): GitStatusChange {
  const [indexStatus = ".", workTreeStatus = "."] = xy;
  return {
    path,
    previousPath,
    kind: changeKind(xy),
    additions: null,
    deletions: null,
    staged: indexStatus !== "." && indexStatus !== "?",
    unstaged: isUntracked || workTreeStatus !== ".",
    isUntracked,
  };
}

function parseRemotes(output: string | null): string[] {
  if (!output) return [];
  return output
    .split("\n")
    .map((remote) => remote.trim())
    .filter((remote) => remote.length > 0 && remote.length <= 256)
    .slice(0, 100);
}

function findUpstreamRemote(upstream: string, remotes: readonly string[]): string | null {
  return (
    [...remotes]
      .sort((left, right) => right.length - left.length)
      .find((remote) => upstream.startsWith(`${remote}/`)) ?? null
  );
}

function parseDivergence(output: string | null): { ahead: number; behind: number } | null {
  const [aheadText, behindText] = output?.trim().split(/\s+/, 2) ?? [];
  const ahead = Number(aheadText);
  const behind = Number(behindText);
  return Number.isSafeInteger(ahead) && ahead >= 0 && Number.isSafeInteger(behind) && behind >= 0
    ? { ahead, behind }
    : null;
}

function changeKind(xy: string): ProjectChangeKind {
  if (xy === "??") return "added";
  if (xy === "AA" || xy === "DD" || xy.includes("U")) return "conflicted";
  if (xy.includes("R")) return "renamed";
  if (xy.includes("C")) return "copied";
  if (xy.includes("D")) return "deleted";
  if (xy.includes("A")) return "added";
  return "modified";
}

function parseNumstat(output: string): Map<string, LineStats> {
  const records = output.split("\0");
  const stats = new Map<string, LineStats>();
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    const firstTab = record.indexOf("\t");
    const secondTab = firstTab < 0 ? -1 : record.indexOf("\t", firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;

    const pathInRecord = record.slice(secondTab + 1);
    const path = pathInRecord || records[index + 2];
    if (!pathInRecord) index += 2;
    if (!path) continue;
    stats.set(path, {
      additions: parseLineCount(record.slice(0, firstTab)),
      deletions: parseLineCount(record.slice(firstTab + 1, secondTab)),
    });
  }
  return stats;
}

function parseLineCount(value: string): number | null {
  if (value === "-") return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

async function readNewFileStats(rootPath: string, path: string): Promise<LineStats> {
  const data = await readWorkingTreeFile(rootPath, path);
  if (!data || data.byteLength > MAX_GIT_OUTPUT_BYTES || isBinary(data)) {
    return { additions: null, deletions: null };
  }
  const text = data.toString("utf8");
  const additions = text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  return { additions, deletions: 0 };
}

async function createNewFileDiff(rootPath: string, path: string): Promise<ProjectFileDiff> {
  const data = await readWorkingTreeFile(rootPath, path);
  if (!data) throw new ProjectChangeNotFoundError();
  if (data.byteLength > MAX_GIT_OUTPUT_BYTES) throw new ProjectDiffTooLargeError();
  if (isBinary(data)) {
    return { path, patch: `Binary file ${path} has been added.`, binary: true };
  }

  const text = data.toString("utf8");
  const contentLines = text ? text.split("\n") : [];
  if (text.endsWith("\n")) contentLines.pop();
  const patchLines = [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${contentLines.length} @@`,
    ...contentLines.map((line) => `+${line}`),
  ];
  if (text && !text.endsWith("\n")) patchLines.push("\\ No newline at end of file");
  const patch = patchLines.join("\n");
  if (Buffer.byteLength(patch) > MAX_GIT_OUTPUT_BYTES) throw new ProjectDiffTooLargeError();
  return { path, patch, binary: false };
}

async function readWorkingTreeFile(rootPath: string, path: string): Promise<Buffer | null> {
  const absolutePath = join(rootPath, path);
  try {
    const details = await lstat(absolutePath);
    if (details.isSymbolicLink()) {
      return Buffer.from(await readlink(absolutePath), "utf8");
    }
    if (!details.isFile()) return null;
    return readFile(absolutePath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

function isBinary(data: Buffer): boolean {
  return data.subarray(0, 8_000).includes(0);
}

async function runOptionalGit(
  rootPath: string,
  arguments_: readonly string[],
): Promise<string | null> {
  try {
    return await runGit(rootPath, arguments_);
  } catch {
    return null;
  }
}

async function runGit(rootPath: string, arguments_: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", rootPath, ...arguments_], {
    encoding: "utf8",
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    timeout: GIT_TIMEOUT_MS,
  });
  return stdout;
}

function isMaxBufferError(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
  );
}
