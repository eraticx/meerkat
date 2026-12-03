import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import { promisify } from "node:util";

import type { ProjectFile } from "@meerkat/protocol";

const execFileAsync = promisify(execFile);
const MAX_CANDIDATE_PATHS = 100_000;
const MAX_RESULTS = 20;
const SKIPPED_DIRECTORIES = new Set([".git", ".turbo", "build", "dist", "node_modules", "target"]);

interface RankedProjectFile {
  readonly file: ProjectFile;
  readonly score: number;
  readonly depth: number;
}

/**
 * Enumerates and ranks files and directories for one project mention without retaining an index.
 *
 * @param rootPath - Canonical project root approved by the user.
 * @param query - Case-insensitive ordered-character query, which may be empty.
 * @returns Up to 20 best workspace-relative file and directory paths.
 */
export async function searchProjectFilePaths(
  rootPath: string,
  query: string,
): Promise<ProjectFile[]> {
  const paths = (await listGitProjectPaths(rootPath)) ?? (await listDirectoryPaths(rootPath));
  const normalizedQuery = query.toLocaleLowerCase();
  const ranked: RankedProjectFile[] = [];

  for (const file of paths) {
    const score = scoreProjectFile(file.path, normalizedQuery);
    if (score === null) continue;
    insertRankedFile(ranked, {
      file,
      score,
      depth: file.path.split("/").length - 1,
    });
  }

  return ranked.map(({ file }) => file);
}

async function listGitProjectPaths(rootPath: string): Promise<ProjectFile[] | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", rootPath, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      {
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        timeout: 5_000,
      },
    );
    const filePaths = stdout.split("\0").filter(isSafeRelativePath).slice(0, MAX_CANDIDATE_PATHS);
    const paths = new Map<string, ProjectFile>();
    for (const path of filePaths) {
      paths.set(path, { path, kind: "file" });
      addParentDirectories(path, paths);
    }
    return [...paths.values()].slice(0, MAX_CANDIDATE_PATHS);
  } catch {
    return null;
  }
}

async function listDirectoryPaths(rootPath: string): Promise<ProjectFile[]> {
  const paths: ProjectFile[] = [];
  await collectDirectoryPaths(rootPath, "", paths);
  return paths;
}

async function collectDirectoryPaths(
  directoryPath: string,
  relativeDirectory: string,
  paths: ProjectFile[],
): Promise<void> {
  if (paths.length >= MAX_CANDIDATE_PATHS) return;
  const entries = (await readdir(directoryPath, { withFileTypes: true })).sort((left, right) =>
    left.name.localeCompare(right.name),
  );

  for (const entry of entries) {
    if (paths.length >= MAX_CANDIDATE_PATHS) return;
    if (entry.isSymbolicLink()) continue;
    const relativePath = relativeDirectory ? posix.join(relativeDirectory, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) {
        if (isSafeRelativePath(relativePath)) {
          paths.push({ path: relativePath, kind: "directory" });
        }
        await collectDirectoryPaths(join(directoryPath, entry.name), relativePath, paths);
      }
    } else if (entry.isFile() && isSafeRelativePath(relativePath)) {
      paths.push({ path: relativePath, kind: "file" });
    }
  }
}

function addParentDirectories(path: string, paths: Map<string, ProjectFile>): void {
  let directory = posix.dirname(path);
  while (directory !== ".") {
    paths.set(directory, { path: directory, kind: "directory" });
    directory = posix.dirname(directory);
  }
}

function scoreProjectFile(path: string, query: string): number | null {
  const fileNameScore = scoreCandidate(posix.basename(path), query);
  if (fileNameScore !== null) return 200_000 + fileNameScore;
  return scoreCandidate(path, query);
}

function scoreCandidate(candidate: string, query: string): number | null {
  if (!query) return 0;
  const normalizedCandidate = candidate.toLocaleLowerCase();
  if (normalizedCandidate === query) return 100_000 - candidate.length;
  if (normalizedCandidate.startsWith(query)) return 80_000 - candidate.length;
  const substringIndex = normalizedCandidate.indexOf(query);
  if (substringIndex >= 0) return 60_000 - substringIndex * 10 - candidate.length;

  let queryIndex = 0;
  let previousMatch = -1;
  let score = 0;
  for (let candidateIndex = 0; candidateIndex < normalizedCandidate.length; candidateIndex += 1) {
    if (normalizedCandidate[candidateIndex] !== query[queryIndex]) continue;
    const gap = candidateIndex - previousMatch - 1;
    if (gap === 0) score += 8;
    if (isWordBoundary(candidate, candidateIndex)) score += 12;
    score -= gap;
    previousMatch = candidateIndex;
    queryIndex += 1;
    if (queryIndex === query.length) return score - candidate.length / 100;
  }
  return null;
}

function isWordBoundary(value: string, index: number): boolean {
  if (index === 0) return true;
  const previous = value[index - 1] ?? "";
  const current = value[index] ?? "";
  return "/-_. ".includes(previous) || (isLowercaseLetter(previous) && isUppercaseLetter(current));
}

function isLowercaseLetter(value: string): boolean {
  return value >= "a" && value <= "z";
}

function isUppercaseLetter(value: string): boolean {
  return value >= "A" && value <= "Z";
}

function insertRankedFile(ranked: RankedProjectFile[], candidate: RankedProjectFile): void {
  const index = ranked.findIndex((current) => compareRankedFiles(candidate, current) < 0);
  if (index < 0) {
    if (ranked.length < MAX_RESULTS) ranked.push(candidate);
    return;
  }
  ranked.splice(index, 0, candidate);
  if (ranked.length > MAX_RESULTS) ranked.pop();
}

function compareRankedFiles(left: RankedProjectFile, right: RankedProjectFile): number {
  if (left.score !== right.score) return right.score - left.score;
  if (left.depth !== right.depth) return left.depth - right.depth;
  if (left.file.path.length !== right.file.path.length) {
    return left.file.path.length - right.file.path.length;
  }
  return left.file.path.localeCompare(right.file.path);
}

function isSafeRelativePath(path: string): boolean {
  return (
    path.length > 0 &&
    !/[\0\r\n]/.test(path) &&
    !posix.isAbsolute(path) &&
    path !== ".." &&
    !path.startsWith("../")
  );
}
