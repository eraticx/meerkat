import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { compactUuidSchema } from "@meerkat/protocol";
import type { MeerkatPaths } from "../storage/paths.js";

export type AttachmentPaths = Pick<
  MeerkatPaths,
  "sessionsDirectory" | "pendingAttachmentsDirectory"
>;

/** 将受验证的会话 ID 解析为附件目录；null 仅访问上传暂存区。 */
export function attachmentDirectory(paths: AttachmentPaths, sessionId: string | null): string {
  if (sessionId === null) return paths.pendingAttachmentsDirectory;
  compactUuidSchema.parse(sessionId.replaceAll("-", ""));
  if (!/^[a-f0-9-]+$/u.test(sessionId)) throw new Error("会话目录标识无效。");
  return join(paths.sessionsDirectory, sessionId, "attachments");
}

/** 内容决定物理文件名；用户文件名不参与路径拼接。 */
export function imageStorageName(data: Buffer): string {
  return `${createHash("sha256").update(data).digest("hex")}.blob`;
}

/** 复制不可变文件到独立目录；支持的文件系统使用写时复制，失败不会发布半个文件。 */
export function copyImageFile(source: string, directory: string, storageName: string): void {
  if (!/^[a-f0-9]{64}\.blob$/u.test(storageName)) throw new Error("附件文件名无效。");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = join(directory, storageName);
  if (existsSync(target)) return;
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    copyFileSync(source, temporary, constants.COPYFILE_FICLONE);
    // Windows 刷盘要求句柄可写；r+ 打开已复制的临时文件，不截断内容。
    const fd = openSync(temporary, "r+");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Writes immutable image bytes once, using a content hash as their storage name.
 * Synchronous durability matches Pi's append boundary; failures never publish file metadata.
 */
export function storeImageFile(directory: string, data: Buffer): string {
  const name = imageStorageName(data);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = join(directory, name);
  if (existsSync(target)) return name;
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
  return name;
}
