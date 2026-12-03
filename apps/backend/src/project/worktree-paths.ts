import { lstat, realpath, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { ApiServiceError } from "../server/errors.js";

/** True when child is the same canonical path or inside parent, with platform-aware separators. */
export function containsPath(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return (
    path === "" ||
    (!path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) &&
      path !== ".." &&
      !isAbsolute(path))
  );
}

/** Canonicalizes missing paths through the nearest existing ancestor without creating directories. */
export async function canonicalFuturePath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await canonicalFuturePath(parent), basename(path));
  }
}

/** Validates a user-chosen root; existing symlinks, nonempty directories and protected overlaps fail. */
export async function validateWorktreeTarget(
  path: string,
  existingRoots: readonly string[],
  protectedRoots: readonly string[],
): Promise<string> {
  if (!isAbsolute(path) || path.includes("\0"))
    throw new ApiServiceError("INVALID_REQUEST", "工作树目标需要完整的绝对路径。");
  const target = await canonicalFuturePath(resolve(path));
  for (const root of existingRoots) {
    if (containsPath(root, target) || containsPath(target, root))
      throw new ApiServiceError("INVALID_REQUEST", "目标不能覆盖或嵌套现有项目或工作树目录。");
  }
  for (const root of protectedRoots) {
    if (containsPath(root, target) || containsPath(target, root))
      throw new ApiServiceError("INVALID_REQUEST", "目标与仓库或应用运行数据目录冲突。");
  }
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory() || (await readdir(path)).length > 0)
      throw new ApiServiceError("INVALID_REQUEST", "目标必须是新目录或空目录，不能是符号链接。");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  return target;
}

/** Summarizes ignored entries and fingerprints their descendants without reading file contents. */
export async function ignoredFileSignatures(
  root: string,
  paths: readonly string[],
): Promise<string[]> {
  const signatures: string[] = [];
  async function visit(path: string): Promise<void> {
    const info = await lstat(join(root, path));
    signatures.push(`${path}\0${info.mode}\0${info.size}\0${info.mtimeMs}\0${info.ctimeMs}`);
    if (signatures.length > 100_000)
      throw new ApiServiceError(
        "INVALID_REQUEST",
        "本地忽略文件过多，无法安全预览删除，请自行处理后重试。",
      );
    if (info.isDirectory()) {
      for (const name of (await readdir(join(root, path))).sort()) await visit(join(path, name));
    }
  }
  for (const path of paths.toSorted()) await visit(path);
  return signatures;
}
