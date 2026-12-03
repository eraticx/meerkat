import { constants } from "node:fs";
import { lstat, open, readlink, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type { ProjectFilePreview } from "@meerkat/protocol";

const MAX_PROJECT_FILE_PREVIEW_BYTES = 2 * 1_024 * 1_024;

/** Signals that a requested preview path does not identify a readable project file. */
export class ProjectFileNotFoundError extends Error {}

/** Signals that a requested preview cannot be rendered as bounded UTF-8 text. */
export class ProjectFileNotPreviewableError extends Error {}

/**
 * Reads bounded current file content without leaving the registered project root.
 *
 * @param rootPath - Canonical project directory used as the preview boundary.
 * @param path - Workspace-relative path accepted by the project preview contract.
 * @returns Current UTF-8 text, or a symbolic link's target text.
 * @throws {ProjectFileNotFoundError} When the path is missing or is not a regular file.
 * @throws {ProjectFileNotPreviewableError} For paths outside the root, binary files or files over 2 MiB.
 */
export async function readProjectFilePreview(
  rootPath: string,
  path: string,
): Promise<ProjectFilePreview> {
  const absolutePath = resolve(rootPath, path);
  const relativePath = relative(rootPath, absolutePath);
  if (isOutsideRoot(relativePath)) {
    throw new ProjectFileNotPreviewableError();
  }

  let data: Buffer;
  try {
    const canonicalParent = await realpath(dirname(absolutePath));
    const relativeParent = relative(rootPath, canonicalParent);
    if (isOutsideRoot(relativeParent)) {
      throw new ProjectFileNotPreviewableError();
    }
    const details = await lstat(absolutePath);
    if (details.isSymbolicLink()) {
      data = Buffer.from(await readlink(absolutePath), "utf8");
    } else {
      if (!details.isFile()) throw new ProjectFileNotFoundError();
      data = await readRegularProjectFile(rootPath, absolutePath);
    }
  } catch (error) {
    if (
      error instanceof ProjectFileNotFoundError ||
      error instanceof ProjectFileNotPreviewableError
    ) {
      throw error;
    }
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new ProjectFileNotFoundError();
    }
    throw error;
  }

  if (data.byteLength > MAX_PROJECT_FILE_PREVIEW_BYTES || data.subarray(0, 8_000).includes(0)) {
    throw new ProjectFileNotPreviewableError();
  }
  try {
    return { path, content: new TextDecoder("utf-8", { fatal: true }).decode(data) };
  } catch {
    throw new ProjectFileNotPreviewableError();
  }
}

function isOutsideRoot(relativePath: string): boolean {
  return relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath);
}

async function readRegularProjectFile(rootPath: string, absolutePath: string): Promise<Buffer> {
  const canonicalPath = await realpath(absolutePath);
  if (isOutsideRoot(relative(rootPath, canonicalPath))) {
    throw new ProjectFileNotPreviewableError();
  }

  const handle = await open(canonicalPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const details = await handle.stat();
    if (!details.isFile()) throw new ProjectFileNotFoundError();
    const verifiedPath = await realpath(canonicalPath);
    if (isOutsideRoot(relative(rootPath, verifiedPath))) {
      throw new ProjectFileNotPreviewableError();
    }
    const verifiedDetails = await stat(verifiedPath);
    if (details.dev !== verifiedDetails.dev || details.ino !== verifiedDetails.ino) {
      throw new ProjectFileNotPreviewableError();
    }
    return await readBoundedFile(handle);
  } finally {
    await handle.close();
  }
}

async function readBoundedFile(handle: Awaited<ReturnType<typeof open>>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  while (totalBytes <= MAX_PROJECT_FILE_PREVIEW_BYTES) {
    const remainingBytes = MAX_PROJECT_FILE_PREVIEW_BYTES + 1 - totalBytes;
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1_024, remainingBytes));
    const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, null);
    if (bytesRead === 0) break;
    chunks.push(chunk.subarray(0, bytesRead));
    totalBytes += bytesRead;
    if (totalBytes > MAX_PROJECT_FILE_PREVIEW_BYTES) {
      throw new ProjectFileNotPreviewableError();
    }
  }

  return Buffer.concat(chunks, totalBytes);
}
