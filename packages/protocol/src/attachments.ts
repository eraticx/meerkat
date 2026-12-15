import { z } from "zod";

import { compactUuidSchema } from "./uuid.js";

/** Image media types accepted by Session prompts. */
export const imageMediaTypeSchema = z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export type ImageMediaType = z.infer<typeof imageMediaTypeSchema>;

/** Maximum number of images accepted by one Session prompt. */
export const MAX_SESSION_ATTACHMENTS = 10;

/** Metadata for one uploaded image; binary content remains in Backend storage. */
export const attachmentSchema = z
  .object({
    id: compactUuidSchema,
    fileName: z.string().min(1).max(255),
    mediaType: imageMediaTypeSchema,
    size: z
      .number()
      .int()
      .min(1)
      .max(5 * 1024 * 1024),
  })
  .strict();

export type Attachment = z.infer<typeof attachmentSchema>;

/** 附件内容的会话范围与可选预览宽度；省略宽度返回完整原图，ID 仅允许安全的 UUID 目录标识。 */
export const attachmentContentQuerySchema = z
  .object({
    sessionId: z
      .string()
      .refine(
        (value) =>
          /^[a-f0-9-]+$/u.test(value) &&
          compactUuidSchema.safeParse(value.replaceAll("-", "")).success,
        "Invalid attachment Session ID",
      )
      .optional(),
    width: z.number().int().min(64).max(2048).optional(),
  })
  .strict();

/** Response body returned after one image attachment is uploaded. */
export const uploadAttachmentResponseSchema = z
  .object({
    attachment: attachmentSchema,
  })
  .strict();
