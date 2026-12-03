import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import type { ListProjectDirectoryQuery, ProjectDirectoryPage } from "@meerkat/protocol";

/** A public-safe failure for missing, unreadable or out-of-bound directory selections. */
export class ProjectDirectoryNotReadableError extends Error {}

/**
 * Lists one directory without recursion, Git internals or symbolic-link traversal.
 * @param rootPath - Canonical approved root used as the access boundary.
 * @param query - Root-relative directory and bounded pagination parameters.
 * @returns Sorted direct children with root-relative paths and an explicit next offset.
 * @throws {ProjectDirectoryNotReadableError} For unavailable directories or unsafe paths.
 */
export async function readProjectDirectory(
  rootPath: string,
  query: ListProjectDirectoryQuery,
): Promise<ProjectDirectoryPage> {
  try {
    if (query.path.split(/[\\/]/).some((part) => part === ".." || part.toLowerCase() === ".git")) {
      throw new ProjectDirectoryNotReadableError();
    }
    const absolutePath = resolve(rootPath, query.path);
    const localPath = relative(rootPath, absolutePath);
    assertInsideRoot(localPath);
    // Check every component, not just the final directory: even internal directory symlinks are not browsable.
    let current = rootPath;
    for (const part of localPath.split(sep).filter(Boolean)) {
      current = join(current, part);
      const details = await lstat(current);
      if (!details.isDirectory() || details.isSymbolicLink())
        throw new ProjectDirectoryNotReadableError();
    }
    const canonicalPath = await realpath(absolutePath);
    assertInsideRoot(relative(rootPath, canonicalPath));
    const before = await lstat(canonicalPath);
    if (!before.isDirectory() || before.isSymbolicLink())
      throw new ProjectDirectoryNotReadableError();
    const entries = (await readdir(canonicalPath, { withFileTypes: true }))
      .filter(
        (entry) =>
          entry.name.toLowerCase() !== ".git" &&
          !entry.isSymbolicLink() &&
          (entry.isDirectory() || entry.isFile()),
      )
      .sort(
        (left, right) =>
          Number(right.isDirectory()) - Number(left.isDirectory()) ||
          left.name.localeCompare(right.name) ||
          (left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
      );
    const verifiedPath = await realpath(absolutePath);
    assertInsideRoot(relative(rootPath, verifiedPath));
    const after = await lstat(absolutePath);
    if (
      verifiedPath !== canonicalPath ||
      after.isSymbolicLink() ||
      before.dev !== after.dev ||
      before.ino !== after.ino
    ) {
      throw new ProjectDirectoryNotReadableError();
    }
    const path = localPath.split(sep).join("/");
    const end = query.offset + query.limit;
    return {
      path,
      parentPath: path ? path.split("/").slice(0, -1).join("/") : null,
      entries: entries.slice(query.offset, end).map((entry) => ({
        path: [path, entry.name].filter(Boolean).join("/"),
        kind: entry.isDirectory() ? "directory" : "file",
      })),
      nextOffset: end < entries.length ? end : null,
    };
  } catch {
    // Never surface raw OS errors, private paths or directory contents through an error response.
    throw new ProjectDirectoryNotReadableError();
  }
}

function assertInsideRoot(path: string): void {
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new ProjectDirectoryNotReadableError();
  }
}
