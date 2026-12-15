import {
  attachmentContentQuerySchema,
  uploadAttachmentResponseSchema,
  type Attachment,
} from "@meerkat/protocol";

import { buildBackendUrl, request } from "@meerkat/local-client";

/**
 * Uploads one image for a future user message.
 *
 * @param file - PNG, JPEG or WebP image no larger than 5 MB.
 * @returns Pending attachment metadata.
 */
export async function uploadAttachment(file: File): Promise<Attachment> {
  const response = await request(`/api/attachments?fileName=${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers: { "content-type": file.type },
    body: file,
  });
  return uploadAttachmentResponseSchema.parse(await response.json()).attachment;
}

/**
 * Deletes one uploaded image before it is assigned to a Session.
 *
 * @param attachmentId - Pending attachment UUID.
 */
export async function deletePendingAttachment(attachmentId: string): Promise<void> {
  await request(`/api/attachments/${encodeURIComponent(attachmentId)}`, { method: "DELETE" });
}

/**
 * Builds the Backend URL used to render persisted image content.
 *
 * @param attachmentId - Public attachment UUID.
 * @param sessionId - 所属会话；省略时仅访问上传暂存区。
 * @param width - 可选预览图最大宽度（像素）；省略时返回完整原图。
 * @returns Loopback image URL.
 */
export function attachmentContentUrl(
  attachmentId: string,
  sessionId?: string | null,
  width?: number,
): string {
  return buildBackendUrl(attachmentContentPath(attachmentId, sessionId, width), true);
}

/** 构造同一文件内容接口的相对路径，供预览与下载共用会话范围。 */
export function attachmentContentPath(
  attachmentId: string,
  sessionId?: string | null,
  width?: number,
): string {
  const query = attachmentContentQuerySchema.parse({
    sessionId: sessionId ?? undefined,
    width,
  });
  const path = `/api/attachments/${encodeURIComponent(attachmentId)}/content`;
  const params = new URLSearchParams();
  if (query.sessionId) params.set("sessionId", query.sessionId);
  if (query.width !== undefined) params.set("width", String(query.width));
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}
