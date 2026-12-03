import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { ProjectChange } from "@meerkat/protocol";

import { readProjectFileDiff } from "./git-review.js";

const execFileAsync = promisify(execFile);
const MAX_DIFF_BYTES = 16 * 1_024;
const MAX_DIFF_FILES = 32;
const DIFF_READ_CONCURRENCY = 4;
const GIT_TIMEOUT_MS = 10_000;
const TRUNCATION_MARKER = "\n... [diff truncated]";

/** Bounded Git evidence and whether some patches could not be included in full. */
export interface CommitMessageContext {
  readonly text: string;
  readonly truncated: boolean;
}

/**
 * Collects the complete file list/stat and shares the patch budget across sampled files.
 * @param rootPath - Canonical repository root used by the read-only Git commands.
 * @param hasHead - Whether tracked changes can be compared against HEAD.
 * @param includeUnstaged - Whether working-tree changes belong to the target commit.
 * @param files - Files already filtered to the target commit's staging mode.
 * @returns Prompt evidence with bounded UTF-8 patches; missing patches remain in the file list.
 */
export async function collectCommitMessageContext(
  rootPath: string,
  hasHead: boolean,
  includeUnstaged: boolean,
  files: readonly ProjectChange[],
): Promise<CommitMessageContext> {
  const fileList = files.map((file) => `- ${file.kind.toUpperCase()}: ${file.path}`).join("\n");
  const sections = [`待提交文件列表 (${files.length} 个文件):\n${fileList}`];
  const statArguments = hasHead
    ? ["diff", ...(includeUnstaged ? ["HEAD"] : ["--cached"]), "--stat", "--", "."]
    : includeUnstaged
      ? ["status", "--short"]
      : ["diff", "--cached", "--stat", "--", "."];
  try {
    const { stdout } = await execFileAsync("git", ["-C", rootPath, ...statArguments], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout: GIT_TIMEOUT_MS,
    });
    if (stdout.trim()) sections.push(`--- Stat ---\n${stdout.trim()}`);
  } catch {
    // The complete file list remains available when optional stats cannot be read.
  }

  const sourceFiles = files.filter((file) => !isGeneratedFile(file.path));
  const generatedFiles = files.filter((file) => isGeneratedFile(file.path));
  const selectedFiles = [
    ...sampleFiles(sourceFiles, MAX_DIFF_FILES),
    ...sampleFiles(generatedFiles, Math.max(0, MAX_DIFF_FILES - sourceFiles.length)),
  ];
  const patches = new Map<ProjectChange, string>();
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(DIFF_READ_CONCURRENCY, selectedFiles.length) }, async () => {
      for (let index = nextIndex++; index < selectedFiles.length; index = nextIndex++) {
        const file = selectedFiles[index];
        if (!file) continue;
        try {
          const patch = await readFilePatch(rootPath, hasHead, includeUnstaged, file);
          // Keep retained memory bounded even when several individual patches are large.
          patches.set(file, truncatePatch(patch, MAX_DIFF_BYTES));
        } catch {
          // Unavailable or oversized files are represented by their status and path.
        }
      }
    }),
  );

  let truncated = selectedFiles.length < files.length;
  let remainingBytes = MAX_DIFF_BYTES;
  let remainingWeight = selectedFiles.reduce((sum, file) => sum + patchWeight(file), 0);
  for (const file of selectedFiles) {
    const weight = patchWeight(file);
    const budget = Math.floor((remainingBytes * weight) / remainingWeight);
    remainingWeight -= weight;
    const patch = patches.get(file);
    if (!patch) {
      truncated = true;
      continue;
    }
    const header = `--- Diff: ${file.path} ---\n`;
    const patchBudget = budget - Buffer.byteLength(header) - 2;
    if (patchBudget <= Buffer.byteLength(TRUNCATION_MARKER)) {
      truncated = true;
      continue;
    }
    const excerpt = truncatePatch(patch, patchBudget);
    truncated ||= excerpt !== patch || patch.endsWith(TRUNCATION_MARKER);
    const section = header + excerpt;
    sections.push(section);
    remainingBytes -= Buffer.byteLength(section) + 2;
  }
  if (truncated) {
    sections.push("Diff 已采样或截断：改动范围以完整文件列表和 Stat 为准，不推测未展示的实现。");
  }
  return { text: sections.join("\n\n"), truncated };
}

/** Reads the selected staging mode without using a shell or external Git diff drivers. */
async function readFilePatch(
  rootPath: string,
  hasHead: boolean,
  includeUnstaged: boolean,
  file: ProjectChange,
): Promise<string> {
  if (includeUnstaged && (!hasHead || (file.kind === "added" && !file.staged))) {
    return (await readProjectFileDiff(rootPath, file.path)).patch;
  }
  const paths = file.previousPath ? [file.previousPath, file.path] : [file.path];
  const { stdout } = await execFileAsync(
    "git",
    [
      "-C",
      rootPath,
      "--literal-pathspecs",
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--unified=3",
      ...(includeUnstaged ? ["HEAD"] : ["--cached"]),
      "--",
      ...paths,
    ],
    { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: GIT_TIMEOUT_MS },
  );
  return stdout.trim();
}

/** Samples across the full sorted file list so later directories retain patch coverage. */
function sampleFiles(files: readonly ProjectChange[], limit: number): readonly ProjectChange[] {
  if (files.length <= limit) return files;
  const sampled: ProjectChange[] = [];
  for (let slot = 0; slot < limit; slot++) {
    const file = files[Math.floor((slot * files.length) / limit)];
    if (file) sampled.push(file);
  }
  return sampled;
}

/** Gives source changes more space than lockfiles and common generated outputs. */
function patchWeight(file: ProjectChange): number {
  return isGeneratedFile(file.path) ? 1 : 4;
}

function isGeneratedFile(path: string): boolean {
  return /(?:^|\/)(?:[^/]+-lock\.(?:json|yaml)|[^/]+\.lockb?|npm-shrinkwrap\.json|dist|build|vendor|__generated__|generated)(?:\/|$)|(?:\.generated\.|\.min\.|\.map$)|(?:^|\/)drizzle\/meta\//u.test(
    path,
  );
}

/** Truncates on UTF-8 boundaries, including the marker in the supplied byte budget. */
function truncatePatch(patch: string, maxBytes: number): string {
  const data = Buffer.from(patch);
  if (data.byteLength <= maxBytes) return patch;
  const prefix = new TextDecoder().decode(
    data.subarray(0, maxBytes - Buffer.byteLength(TRUNCATION_MARKER)),
    { stream: true },
  );
  return prefix + TRUNCATION_MARKER;
}
