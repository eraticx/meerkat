import { rmSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { and, eq, isNull, lt, or } from "drizzle-orm";
import {
  imageMediaTypeSchema,
  storedAttachmentSchema,
  type StoredAttachment,
  type Attachment,
  type ImageMediaType,
} from "@meerkat/protocol";

import type { MeerkatDatabase } from "../storage/database.js";
import { attachmentTable } from "../storage/schema.js";
import {
  attachmentDirectory,
  copyImageFile,
  imageStorageName,
  storeImageFile,
  type AttachmentPaths,
} from "./files.js";

const ABANDONED_PENDING_ATTACHMENT_AGE_MS = 24 * 60 * 60 * 1_000;

/** 附件不存在、不属于指定会话或已离开上传暂存区。 */
export class AttachmentNotFoundError extends Error {}

/** 用于模型请求或 HTTP 响应的原始图片字节。 */
export interface LoadedAttachment extends Attachment {
  data: Buffer;
}

/** 管理暂存上传与会话私有文件；会话文件不按 Entry 引用回收。 */
export class AttachmentService {
  public constructor(
    private readonly database: MeerkatDatabase,
    private readonly paths: AttachmentPaths,
  ) {}

  /** 保存已校验且不超过上传限制的图片；每次上传保留独立 ID 和显示名称。 */
  public async createAttachment(
    fileName: string,
    mediaType: ImageMediaType,
    data: Buffer,
  ): Promise<Attachment> {
    const row = this.database.orm
      .insert(attachmentTable)
      .values({
        id: randomUUID().replaceAll("-", ""),
        sessionId: null,
        fileName: basename(fileName.trim()).slice(0, 255) || "image",
        mediaType,
        size: data.byteLength,
        storageName: storeImageFile(attachmentDirectory(this.paths, null), data),
        createdAt: new Date(),
      })
      .returning()
      .get();
    return toAttachment(row);
  }

  /** 读取指定会话的文件；未传会话时只读取暂存上传，不回退到其他会话。 */
  public async loadAttachment(
    attachmentId: string,
    abortSignal?: AbortSignal,
    sessionId?: string,
  ): Promise<LoadedAttachment> {
    abortSignal?.throwIfAborted();
    return this.loadRow(this.requireRow(attachmentId, sessionId), abortSignal);
  }

  /** 读取本次输入可使用的文件：暂存上传，或此前已归入同一会话的上传。 */
  public async loadInputAttachment(
    attachmentId: string,
    sessionId: string,
  ): Promise<LoadedAttachment> {
    const row = this.database.orm
      .select()
      .from(attachmentTable)
      .where(
        and(
          eq(attachmentTable.id, attachmentId),
          or(isNull(attachmentTable.sessionId), eq(attachmentTable.sessionId, sessionId)),
        ),
      )
      .get();
    if (!row) throw new AttachmentNotFoundError();
    return this.loadRow(row);
  }

  /** 将上传原子归属到会话；重复提交到同一会话幂等，拒绝其他会话的附件及重复 ID。 */
  public adoptUploads(sessionId: string, attachmentIds: readonly string[]): void {
    if (!attachmentIds.length) return;
    if (new Set(attachmentIds).size !== attachmentIds.length) throw new AttachmentNotFoundError();
    const pendingNames = new Set<string>();
    this.database.orm.transaction((tx) => {
      for (const id of attachmentIds) {
        const owned = tx
          .select()
          .from(attachmentTable)
          .where(and(eq(attachmentTable.id, id), eq(attachmentTable.sessionId, sessionId)))
          .get();
        if (owned) continue;
        const row = tx
          .select()
          .from(attachmentTable)
          .where(and(eq(attachmentTable.id, id), isNull(attachmentTable.sessionId)))
          .get();
        if (!row) throw new AttachmentNotFoundError();
        copyImageFile(
          join(attachmentDirectory(this.paths, null), row.storageName),
          attachmentDirectory(this.paths, sessionId),
          row.storageName,
        );
        tx.update(attachmentTable)
          .set({ sessionId })
          .where(and(eq(attachmentTable.id, id), isNull(attachmentTable.sessionId)))
          .run();
        pendingNames.add(row.storageName);
      }
    });
    for (const name of pendingNames) this.removePendingFileIfUnused(name);
  }

  /** 启动时清理超过 24 小时的暂存上传；会话内文件始终保留到会话删除。 */
  public async cleanupAbandonedPendingAttachments(now = new Date()): Promise<number> {
    const rows = this.database.orm
      .select()
      .from(attachmentTable)
      .where(
        and(
          isNull(attachmentTable.sessionId),
          lt(
            attachmentTable.createdAt,
            new Date(now.getTime() - ABANDONED_PENDING_ATTACHMENT_AGE_MS),
          ),
        ),
      )
      .all();
    for (const row of rows) await this.deletePendingAttachment(row.id);
    return rows.length;
  }

  /** 仅删除未归档的上传；同内容的其他暂存上传继续保留文件。 */
  public async deletePendingAttachment(attachmentId: string): Promise<void> {
    const row = this.requireRow(attachmentId);
    this.database.orm
      .delete(attachmentTable)
      .where(and(eq(attachmentTable.id, attachmentId), isNull(attachmentTable.sessionId)))
      .run();
    this.removePendingFileIfUnused(row.storageName);
  }

  /** 保存模型或工具图片；仅在指定会话内按内容去重，可优先保留本次上传的显示元数据。 */
  public captureImage(
    data: string,
    mimeType: string,
    sessionId: string,
    preferredId?: string,
  ): StoredAttachment {
    const mediaType = imageMediaTypeSchema.parse(mimeType);
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length) throw new Error("Image attachment is empty.");
    const storageName = imageStorageName(bytes);
    const preferred = preferredId ? this.requireRow(preferredId, sessionId) : undefined;
    if (preferred?.storageName === storageName && preferred.mediaType === mediaType)
      return existingMetadata(preferred);
    const existing = this.database.orm
      .select()
      .from(attachmentTable)
      .where(
        and(
          eq(attachmentTable.sessionId, sessionId),
          eq(attachmentTable.storageName, storageName),
          eq(attachmentTable.mediaType, mediaType),
        ),
      )
      .get();
    if (existing) return existingMetadata(existing);
    storeImageFile(attachmentDirectory(this.paths, sessionId), bytes);
    const row = this.database.orm
      .insert(attachmentTable)
      .values({
        id: randomUUID().replaceAll("-", ""),
        sessionId,
        fileName: "image",
        mediaType,
        size: bytes.length,
        storageName,
        createdAt: new Date(),
      })
      .returning()
      .get();
    return existingMetadata(row);
  }

  /** 返回会话内的稳定文件标识与元数据；未传会话时仅访问暂存区。 */
  public getStoredAttachment(id: string, sessionId?: string): StoredAttachment {
    return existingMetadata(this.requireRow(id, sessionId));
  }

  /** 工具分发前确认附件属于该会话且原始文件仍然可用。 */
  public requireSessionAccess(sessionId: string, attachmentId: string): StoredAttachment {
    const metadata = this.getStoredAttachment(attachmentId, sessionId);
    if (!this.hasAttachmentFile(attachmentId, sessionId)) throw new AttachmentNotFoundError();
    return metadata;
  }

  /** 只探测指定会话（或暂存区）的文件，不使用其他会话的副本掩盖文件缺失。 */
  public hasAttachmentFile(id: string, sessionId?: string): boolean {
    try {
      const row = this.requireRow(id, sessionId);
      const file = statSync(join(attachmentDirectory(this.paths, row.sessionId), row.storageName));
      return file.isFile() && file.size === row.size;
    } catch {
      return false;
    }
  }

  /** 从会话清单恢复元数据；文件仍必须位于本会话目录，身份冲突时拒绝恢复。 */
  public restoreAttachment(value: StoredAttachment, sessionId: string): void {
    const ref = storedAttachmentSchema.parse(value);
    const existing = this.database.orm
      .select()
      .from(attachmentTable)
      .where(and(eq(attachmentTable.id, ref.id), eq(attachmentTable.sessionId, sessionId)))
      .get();
    if (
      existing &&
      (existing.storageName !== ref.storageName || existing.mediaType !== ref.mediaType)
    )
      throw new Error("Attachment manifest conflicts with its stored identity.");
    this.database.orm
      .insert(attachmentTable)
      .values({ ...ref, sessionId, createdAt: new Date() })
      .onConflictDoNothing()
      .run();
  }

  /** fork 复制继承附件的文件与元数据，保留消息内 ID；目标会话必须已创建。 */
  public copySessionFiles(
    sourceId: string,
    targetId: string,
    attachmentIds: ReadonlySet<string>,
  ): void {
    this.database.orm.transaction((tx) => {
      for (const id of attachmentIds) {
        const row = this.requireRow(id, sourceId);
        copyImageFile(
          join(attachmentDirectory(this.paths, sourceId), row.storageName),
          attachmentDirectory(this.paths, targetId),
          row.storageName,
        );
        tx.insert(attachmentTable)
          .values({ ...row, sessionId: targetId })
          .onConflictDoNothing()
          .run();
      }
    });
  }

  private requireRow(id: string, sessionId?: string): typeof attachmentTable.$inferSelect {
    const row = this.database.orm
      .select()
      .from(attachmentTable)
      .where(
        and(
          eq(attachmentTable.id, id),
          sessionId === undefined
            ? isNull(attachmentTable.sessionId)
            : eq(attachmentTable.sessionId, sessionId),
        ),
      )
      .get();
    if (!row) throw new AttachmentNotFoundError();
    return row;
  }

  private async loadRow(
    row: typeof attachmentTable.$inferSelect,
    signal?: AbortSignal,
  ): Promise<LoadedAttachment> {
    try {
      return {
        ...toAttachment(row),
        data: await readFile(
          join(attachmentDirectory(this.paths, row.sessionId), row.storageName),
          {
            signal,
          },
        ),
      };
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        throw new AttachmentNotFoundError();
      throw error;
    }
  }

  private removePendingFileIfUnused(storageName: string): void {
    const remaining = this.database.orm
      .select({ id: attachmentTable.id })
      .from(attachmentTable)
      .where(and(isNull(attachmentTable.sessionId), eq(attachmentTable.storageName, storageName)))
      .get();
    if (!remaining)
      rmSync(join(attachmentDirectory(this.paths, null), storageName), { force: true });
  }
}

function existingMetadata(row: typeof attachmentTable.$inferSelect): StoredAttachment {
  return storedAttachmentSchema.parse({
    id: row.id,
    fileName: row.fileName,
    mediaType: row.mediaType,
    size: row.size,
    storageName: row.storageName,
  });
}

function toAttachment(row: typeof attachmentTable.$inferSelect): Attachment {
  return {
    id: row.id,
    fileName: row.fileName,
    mediaType: imageMediaTypeSchema.parse(row.mediaType),
    size: row.size,
  };
}
