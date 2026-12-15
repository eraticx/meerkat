import type { IncomingMessage } from "node:http";

import {
  attachmentContentQuerySchema,
  attachmentSchema,
  imageMediaTypeSchema,
  uploadAttachmentResponseSchema,
} from "@meerkat/protocol";

import { renderAttachmentPreview } from "../attachment/preview.js";
import { AttachmentNotFoundError, type AttachmentService } from "../attachment/service.js";
import { ApiServiceError } from "./errors.js";
import { readBinaryBody } from "./read-binary-body.js";
import type { WorkspaceHttpResult } from "./workspace-http.js";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * 处理图片附件的上传、原图/预览图读取与暂存删除接口。
 *
 * @param attachments - 附件存储协调服务。
 * @param request - HTTP 请求对象。
 * @param url - 已解析的请求 URL。
 * @returns 命中附件路由时的响应结果，未命中时返回 `null`。
 */
export async function handleAttachmentRequest(
  attachments: AttachmentService,
  request: IncomingMessage,
  url: URL,
): Promise<WorkspaceHttpResult | null> {
  if (request.method === "POST" && url.pathname === "/api/attachments") {
    const mediaType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
    const parsedMediaType = imageMediaTypeSchema.safeParse(mediaType);
    const fileName = url.searchParams.get("fileName")?.trim();
    if (!parsedMediaType.success || !fileName || fileName.length > 255) {
      throw new ApiServiceError("INVALID_REQUEST", "图片类型或文件名无效。");
    }
    const data = await readBinaryBody(request, MAX_IMAGE_BYTES);
    if (!matchesImageSignature(parsedMediaType.data, data)) {
      throw new ApiServiceError("INVALID_REQUEST", "图片内容与声明类型不匹配。");
    }
    const attachment = await attachments.createAttachment(fileName, parsedMediaType.data, data);
    return {
      status: 201,
      body: uploadAttachmentResponseSchema.parse({ attachment }),
    };
  }

  const attachmentRoute = /^\/api\/attachments\/([^/]+)(\/content)?$/.exec(url.pathname);
  if (!attachmentRoute) {
    return null;
  }
  const attachmentId = attachmentRoute[1] ?? "";
  if (!attachmentSchema.shape.id.safeParse(attachmentId).success) {
    throw new ApiServiceError("INVALID_REQUEST", "图片 ID 格式无效。");
  }

  try {
    if (request.method === "GET" && attachmentRoute[2] === "/content") {
      const rawWidth = url.searchParams.get("width");
      const parsedWidth =
        rawWidth === null ? undefined : /^\d+$/.test(rawWidth) ? Number(rawWidth) : Number.NaN;
      const query = attachmentContentQuerySchema.safeParse({
        sessionId: url.searchParams.get("sessionId") ?? undefined,
        width: parsedWidth,
      });
      if (!query.success) throw new ApiServiceError("INVALID_REQUEST", "图片请求参数无效。");
      const { sessionId, width } = query.data;
      const attachment =
        sessionId === undefined
          ? await attachments.loadAttachment(attachmentId)
          : await attachments.loadInputAttachment(attachmentId, sessionId);
      const rendered =
        width === undefined
          ? { content: attachment.data, mediaType: attachment.mediaType }
          : await renderAttachmentPreview(attachment, width);
      return {
        status: 200,
        content: rendered.content,
        mediaType: rendered.mediaType,
        fileName: attachment.fileName,
      };
    }
    if (request.method === "DELETE" && attachmentRoute[2] === undefined) {
      await attachments.deletePendingAttachment(attachmentId);
      return { status: 204 };
    }
  } catch (error) {
    if (error instanceof AttachmentNotFoundError) {
      throw new ApiServiceError(
        "ATTACHMENT_NOT_FOUND",
        "图片不存在、不属于该会话或已离开上传暂存区。",
      );
    }
    throw error;
  }
  return null;
}

function matchesImageSignature(
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif",
  data: Buffer,
): boolean {
  switch (mediaType) {
    case "image/gif":
      return ["GIF87a", "GIF89a"].includes(data.subarray(0, 6).toString("ascii"));
    case "image/png":
      return data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case "image/jpeg":
      return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    case "image/webp":
      return (
        data.subarray(0, 4).toString("ascii") === "RIFF" &&
        data.subarray(8, 12).toString("ascii") === "WEBP"
      );
  }
}
