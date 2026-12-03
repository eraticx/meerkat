import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** 语义化工具路径解析的附加选项。 */
export interface ResolveExistingToolPathOptions {
  /** 用于错误提示的路径业务名称，例如“搜索路径”或“命令工作目录”。 */
  readonly label: string;
  /** 是否允许解析工作区及附加目录之外的路径。 */
  readonly allowOutsideWorkspace?: boolean;
  /** 同工作区授权的其他规范根目录。 */
  readonly additionalRoots?: readonly string[];
}

/**
 * Creates a cached canonical root resolver that clears rejected attempts and translates missing or
 * inaccessible root errors into actionable messages without leaking host paths.
 *
 * @param rootPath - Configured absolute workspace directory.
 * @returns A resolver returning the canonical workspace root path.
 * @throws When the workspace root does not exist, is not a directory, or cannot be accessed.
 */
export function createCanonicalRootResolver(rootPath: string): () => Promise<string> {
  let canonicalRootPromise: Promise<string> | null = null;
  return () => {
    if (!canonicalRootPromise) {
      canonicalRootPromise = realpath(rootPath).catch((error: unknown) => {
        canonicalRootPromise = null;
        throw formatCanonicalRootError(error);
      });
    }
    return canonicalRootPromise;
  };
}

/**
 * Resolves an existing path and enforces the workspace boundary unless external access is allowed.
 *
 * @param rootPath - Canonical workspace root.
 * @param inputPath - Model-provided absolute path or path relative to the workspace.
 * @param allowOutsideWorkspace - Whether canonical external paths are permitted.
 * @param additionalRoots - Other canonical directories registered with the same workspace.
 * @returns The canonical existing target path.
 */
export async function resolveExistingWorkspacePath(
  rootPath: string,
  inputPath: string,
  allowOutsideWorkspace = false,
  additionalRoots: readonly string[] = [],
): Promise<string> {
  const candidate = await realpath(resolve(rootPath, inputPath));
  if (!allowOutsideWorkspace) requireContainedPath(rootPath, candidate, additionalRoots);
  return candidate;
}

/**
 * Resolves an existing tool path and converts filesystem errors into concise, user- and model-readable
 * diagnostics without altering raw `ENOENT` semantics for callers of `resolveExistingWorkspacePath`.
 *
 * @param rootPath - Canonical workspace root.
 * @param inputPath - Model-provided absolute path or path relative to the workspace.
 * @param options - Path label and workspace boundary settings.
 * @returns The canonical existing target path.
 * @throws When the path escapes allowed roots, does not exist, is a dangling symlink, has a
 * non-directory prefix, or cannot be accessed.
 */
export async function resolveExistingToolPath(
  rootPath: string,
  inputPath: string,
  options: ResolveExistingToolPathOptions,
): Promise<string> {
  const allowOutsideWorkspace = options.allowOutsideWorkspace ?? false;
  const additionalRoots = options.additionalRoots ?? [];
  try {
    return await resolveExistingWorkspacePath(
      rootPath,
      inputPath,
      allowOutsideWorkspace,
      additionalRoots,
    );
  } catch (error) {
    throw await formatToolPathError(
      rootPath,
      inputPath,
      options.label,
      allowOutsideWorkspace,
      additionalRoots,
      error,
    );
  }
}

/**
 * Reports whether an existing path, or the nearest existing ancestor of a missing path, stays in
 * the workspace.
 *
 * @param rootPath - Canonical workspace root.
 * @param inputPath - Absolute path or a path resolved relative to the workspace.
 * @param additionalRoots - Other canonical directories registered with the same workspace.
 * @returns True when the canonical target cannot escape the workspace through `..` or symlinks.
 */
export async function isWorkspacePath(
  rootPath: string,
  inputPath: string,
  additionalRoots: readonly string[] = [],
): Promise<boolean> {
  const candidate = resolve(rootPath, inputPath);
  const roots = [rootPath, ...additionalRoots];
  if (!roots.some((root) => isContainedPath(root, candidate))) return false;
  const canonicalPath = await resolvePotentialPath(candidate);
  return roots.some((root) => isContainedPath(root, canonicalPath));
}

/**
 * Rejects a canonical path outside the canonical workspace root.
 *
 * @param rootPath - Canonical workspace root.
 * @param path - Canonical path to validate.
 * @param additionalRoots - Other canonical directories registered with the same workspace.
 * @throws When the path is outside the workspace.
 */
export function requireContainedPath(
  rootPath: string,
  path: string,
  additionalRoots: readonly string[] = [],
): void {
  if (![rootPath, ...additionalRoots].some((root) => isContainedPath(root, path))) {
    throw new Error("路径超出工作区根目录。");
  }
}

/**
 * Converts a canonical path to its model-visible relative or absolute form.
 *
 * @param rootPath - Canonical workspace root.
 * @param path - Canonical contained or external path.
 * @returns A workspace-relative path, "." for its root, or an absolute external path.
 */
export function toWorkspacePath(rootPath: string, path: string): string {
  return isContainedPath(rootPath, path) ? relative(rootPath, path) || "." : path;
}

function isContainedPath(rootPath: string, path: string): boolean {
  const pathFromRoot = relative(rootPath, path);
  return pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot);
}

/**
 * Canonicalizes the nearest existing ancestor while retaining missing trailing path segments.
 *
 * @param path - Absolute path whose target or parent directories may not exist yet.
 * @returns The path rebuilt below its canonical nearest existing ancestor.
 * @throws When no existing ancestor can be resolved or another filesystem error occurs.
 */
export async function resolvePotentialPath(path: string): Promise<string> {
  let existingAncestor = path;
  const missingSegments: string[] = [];
  while (true) {
    try {
      return resolve(await realpath(existingAncestor), ...missingSegments);
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
      const parent = dirname(existingAncestor);
      if (parent === existingAncestor) throw error;
      missingSegments.unshift(basename(existingAncestor));
      existingAncestor = parent;
    }
  }
}

function formatCanonicalRootError(error: unknown): unknown {
  const code = getErrnoCode(error);
  if (code === "ENOENT" || code === "ENOTDIR") {
    return new Error("工作区根目录不存在或不可访问，请检查项目目录是否已被移动或删除。", {
      cause: error,
    });
  }
  if (code === "EACCES" || code === "EPERM") {
    return new Error("工作区根目录无访问权限，请检查目录权限设置。", { cause: error });
  }
  return error;
}

async function formatToolPathError(
  rootPath: string,
  inputPath: string,
  label: string,
  allowOutsideWorkspace: boolean,
  additionalRoots: readonly string[],
  error: unknown,
): Promise<unknown> {
  const code = getErrnoCode(error);
  if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EACCES" && code !== "EPERM") {
    return error;
  }
  const resolvedInput = resolve(rootPath, inputPath);
  const roots = [rootPath, ...additionalRoots];
  if (!allowOutsideWorkspace && !roots.some((root) => isContainedPath(root, resolvedInput))) {
    return new Error("路径超出工作区根目录。", { cause: error });
  }
  if (resolvedInput === rootPath) {
    return formatCanonicalRootError(error);
  }
  const displayPath = toWorkspacePath(rootPath, resolvedInput);
  if (code === "ENOTDIR") {
    return new Error(`${label}无效，路径前缀包含非目录文件：${displayPath}。`, { cause: error });
  }
  if (code === "EACCES" || code === "EPERM") {
    return new Error(`${label}无访问权限：${displayPath}。`, { cause: error });
  }
  const linkInfo = await lstat(resolvedInput).catch(() => null);
  if (linkInfo?.isSymbolicLink()) {
    return new Error(`${label}是失效的软链接：${displayPath}。`, { cause: error });
  }
  const ancestor = await findNearestExistingDirectory(resolvedInput, roots, allowOutsideWorkspace);
  if (ancestor) {
    const ancestorDisplay = toWorkspacePath(rootPath, ancestor);
    if (ancestorDisplay === ".") {
      return new Error(
        `${label}不存在：${displayPath}（请用 ls 或 find 从工作区根目录确认路径）。`,
        {
          cause: error,
        },
      );
    }
    return new Error(
      `${label}不存在：${displayPath}（最近存在的目录：${ancestorDisplay}，请用 ls 或 find 确认路径）。`,
      { cause: error },
    );
  }
  return new Error(`${label}不存在：${displayPath}。`, { cause: error });
}

async function findNearestExistingDirectory(
  targetPath: string,
  roots: readonly string[],
  allowOutsideWorkspace: boolean,
): Promise<string | null> {
  let current = dirname(targetPath);
  while (true) {
    if (!allowOutsideWorkspace && !roots.some((root) => isContainedPath(root, current))) {
      return null;
    }
    try {
      const canonical = await realpath(current);
      if (!allowOutsideWorkspace && !roots.some((root) => isContainedPath(root, canonical))) {
        return null;
      }
      return (await stat(canonical)).isDirectory() ? canonical : null;
    } catch (error) {
      if (!isMissingPathError(error)) return null;
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

function getErrnoCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function isMissingPathError(error: unknown): error is NodeJS.ErrnoException {
  return getErrnoCode(error) === "ENOENT";
}
