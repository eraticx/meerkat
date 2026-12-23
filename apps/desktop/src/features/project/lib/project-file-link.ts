import { parseLocalFileLink, type LocalFileLink } from "@/lib/local-file-link";

/**
 * Resolves a Markdown file destination inside the active project roots.
 *
 * @param target - Relative path, absolute local path, or file URL with optional source location.
 * @param projectRootPath - Primary root, replaced by the Session's worktree when present.
 * @param additionalRootPaths - Other approved roots, referenced by absolute paths in the preview API.
 * @param sourcePath - Optional preview path; resolve relative destinations from its directory rather than the primary root.
 * @returns Normalized preview path and line, or null for invalid, external or unavailable targets.
 */
export function resolveProjectFileLink(
  target: string,
  projectRootPath: string | null,
  additionalRootPaths: readonly string[] = [],
  sourcePath?: string,
): LocalFileLink | null {
  const link = parseLocalFileLink(target);
  if (!link?.path) return null;
  let destination = link.path;
  if (sourcePath !== undefined && !isAbsolutePath(destination)) {
    const source = resolveProjectFilePath(sourcePath, projectRootPath, additionalRootPaths);
    if (!source) return null;
    destination = source.slice(0, source.lastIndexOf("/") + 1) + destination;
  }
  const path = resolveProjectFilePath(destination, projectRootPath, additionalRootPaths);
  return path ? { path, line: link.line } : null;
}

/**
 * Validates an already decoded preview path against the primary and attached roots.
 * Returns a primary-relative or attached-root absolute path without interpreting URL escapes
 * or source suffixes again, so literal percent signs and fragments in filenames remain valid.
 */
export function resolveProjectFilePath(
  path: string,
  projectRootPath: string | null,
  additionalRootPaths: readonly string[] = [],
): string | null {
  if (!projectRootPath) return null;
  if (
    !path ||
    path.length > 4_096 ||
    /[\0\r\n]/.test(path) ||
    path.startsWith("//") ||
    path.split("/").includes("..")
  )
    return null;
  path = normalizePath(path);

  if (isAbsolutePath(path)) {
    const roots = [projectRootPath, ...additionalRootPaths].map(normalizePath);
    const rootIndex = roots.findIndex((root) => relativeToRoot(path, root) !== null);
    const root = roots[rootIndex];
    if (!root) return null;
    const relative = relativeToRoot(path, root);
    if (!relative) return null;
    path = rootIndex === 0 ? relative : `${root.replace(/\/$/, "")}/${relative}`;
  }

  return path && path !== "." ? path : null;
}

function normalizePath(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const prefix = normalized.startsWith("/") ? "/" : "";
  const result =
    prefix +
    normalized
      .split("/")
      .filter((part) => part && part !== ".")
      .join("/");
  return /^[a-z]:$/i.test(result) ? `${result}/` : result;
}

function relativeToRoot(path: string, root: string): string | null {
  const windows = /^[a-z]:\//i.test(root);
  const prefix = root.endsWith("/") ? root : `${root}/`;
  const matches = windows
    ? path.toLowerCase().startsWith(prefix.toLowerCase())
    : path.startsWith(prefix);
  return matches ? path.slice(prefix.length) : null;
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[a-z]:\//i.test(path);
}
