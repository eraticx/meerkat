import { readFile, stat } from "node:fs/promises";

export const MAX_EDITABLE_TEXT_FILE_BYTES = 200 * 1024;
export const MAX_READABLE_TEXT_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Reads one bounded UTF-8 regular file and rejects binary content.
 *
 * @param file - Canonical file path inside the workspace.
 * @param maximumBytes - Largest accepted file size in bytes.
 * @returns The complete decoded file content.
 */
export async function readTextFile(
  file: string,
  maximumBytes = MAX_EDITABLE_TEXT_FILE_BYTES,
): Promise<string> {
  await requireRegularFile(file);
  if ((await stat(file)).size > maximumBytes) {
    const limitLabel = maximumBytes === MAX_EDITABLE_TEXT_FILE_BYTES ? "200 KB" : "5 MB";
    throw new Error(`文件超过 ${limitLabel} 读取限制。`);
  }
  const content = await readFile(file, "utf8");
  if (content.includes("\0")) {
    throw new Error("不支持读取二进制文件。");
  }
  return content;
}

/**
 * Rejects non-file targets before text reads or edits.
 *
 * @param file - Canonical target path.
 */
export async function requireRegularFile(file: string): Promise<void> {
  if (!(await stat(file)).isFile()) {
    throw new Error("目标不是文件。");
  }
}

/**
 * Validates text before a bounded workspace write.
 *
 * @param content - Complete replacement content.
 */
export function validateTextContent(content: string): void {
  if (content.includes("\0")) {
    throw new Error("不支持写入包含空字节的内容。");
  }
  if (Buffer.byteLength(content, "utf8") > MAX_EDITABLE_TEXT_FILE_BYTES) {
    throw new Error("文件超过 200 KB 写入限制。");
  }
}
