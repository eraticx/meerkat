import { lstat, mkdir, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import type { AgentToolExecutionContext } from "@meerkat/tool-execution";

import { requireContainedPath, resolvePotentialPath } from "./workspace-path.js";

/** Canonical writable path and whether its target currently exists. */
export interface WritableWorkspacePath {
  path: string;
  exists: boolean;
}

/**
 * Resolves a write target and rejects unapproved external paths or target symlinks.
 * Both relative and absolute paths in the primary or additional canonical roots are supported.
 */
export async function resolveWritableWorkspacePath(
  rootPath: string,
  inputPath: string,
  allowOutsideWorkspace: boolean,
  additionalRoots: readonly string[] = [],
): Promise<WritableWorkspacePath> {
  const candidate = resolve(rootPath, inputPath);
  if (!allowOutsideWorkspace) requireContainedPath(rootPath, candidate, additionalRoots);
  const candidateStats = await lstat(candidate).catch((error: unknown) => {
    if (isNodeError(error) && error.code === "ENOENT") return null;
    throw error;
  });
  if (candidateStats) {
    if (candidateStats.isSymbolicLink() && !allowOutsideWorkspace) {
      throw new Error("不允许通过符号链接修改文件。");
    }
    const canonicalPath = await realpath(candidate);
    if (!allowOutsideWorkspace) requireContainedPath(rootPath, canonicalPath, additionalRoots);
    return { path: canonicalPath, exists: true };
  }
  const canonicalPath = await resolvePotentialPath(candidate);
  if (!allowOutsideWorkspace) requireContainedPath(rootPath, canonicalPath, additionalRoots);
  return { path: canonicalPath, exists: false };
}

/**
 * Creates missing parents and rechecks their canonical boundary before a new-file write.
 *
 * @param rootPath - Canonical workspace root.
 * @param targetPath - Canonical potential target returned by resolveWritableWorkspacePath.
 * @param allowOutsideWorkspace - Whether the exact call may create an external file.
 * @param additionalRoots - Other canonical roots registered with this workspace.
 * @returns Target rebuilt below the newly canonicalized parent directory.
 * @throws When directory creation fails or an unapproved parent resolves outside the workspace.
 */
export async function createWritableParent(
  rootPath: string,
  targetPath: string,
  allowOutsideWorkspace: boolean,
  additionalRoots: readonly string[] = [],
): Promise<string> {
  await mkdir(dirname(targetPath), { recursive: true });
  const canonicalParent = await realpath(dirname(targetPath));
  if (!allowOutsideWorkspace) requireContainedPath(rootPath, canonicalParent, additionalRoots);
  return resolve(canonicalParent, basename(targetPath));
}

/** @returns Whether one approved execution may access paths outside the workspace. */
export function canAccessOutsideWorkspace(context: AgentToolExecutionContext): boolean {
  return context.permissionMode === "full-access" || context.userApproved === true;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
