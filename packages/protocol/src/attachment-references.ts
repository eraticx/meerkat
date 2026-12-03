import { z } from "zod";

import { imageMediaTypeSchema } from "./attachments.js";
import { compactUuidSchema } from "./uuid.js";

/** Pi custom Entry type carrying immutable image references instead of inline bytes. */
export const ATTACHMENT_ENTRY_TYPE = "custom.attachment";

/** Portable metadata sufficient to rebuild an attachment index alongside its blob directory. */
export const storedAttachmentSchema = z
  .object({
    id: compactUuidSchema,
    fileName: z.string().min(1).max(255),
    mediaType: imageMediaTypeSchema,
    size: z.number().int().positive(),
    storageName: z.string().regex(/^[a-f0-9]{64}\.blob$/),
  })
  .strict();

export const attachmentManifestSchema = z
  .object({
    attachments: z.array(storedAttachmentSchema).min(1),
  })
  .strict();

export type StoredAttachment = z.infer<typeof storedAttachmentSchema>;

/** Native Pi text fallback for an image; Meerkat restores the corresponding block before inference. */
export function attachmentPlaceholder(id: string): string {
  return `[Meerkat image: ${compactUuidSchema.parse(id)}]`;
}

/** Recognizes a complete image placeholder; ordinary text containing a marker is left untouched. */
export function attachmentIdFromText(text: string): string | null {
  return /^\[Meerkat image: ([a-f0-9]{32})\]$/.exec(text)?.[1] ?? null;
}
