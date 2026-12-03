import { z } from "zod";

import { compactUuidSchema } from "./uuid.js";

export const PLAN_DOCUMENT_ENTRY_TYPE = "custom.plan.doc";
export const PLAN_SELECTION_ENTRY_TYPE = "custom.plan.selection";
export const MAX_PLAN_CONTENT_BYTES = 200 * 1024;

/** Stable plan metadata; raw scalar limits keep its canonical JSON below 4 KiB, independently of Markdown. */
export const sessionPlanSchema = z
  .object({
    id: compactUuidSchema,
    title: z.string().max(512).trim().min(1).max(100),
    fileName: z
      .string()
      .max(255)
      .regex(/^plan-[a-z0-9-]+-[a-f0-9]{32}\.md$/u),
    revision: z.string().regex(/^[a-f0-9]{64}$/u),
    updatedAt: z.iso.datetime().max(40),
  })
  .strict();
export type SessionPlan = z.infer<typeof sessionPlanSchema>;

export const planDocumentEntrySchema = z
  .object({ version: z.literal(1), plan: sessionPlanSchema })
  .strict();
export const planSelectionEntrySchema = z
  .object({ version: z.literal(1), planId: compactUuidSchema })
  .strict();

/** 正文按 UTF-8 字节数在后端限制；协议同时限制字符数和空内容。 */
export const planContentSchema = z
  .string()
  .min(1)
  .max(MAX_PLAN_CONTENT_BYTES)
  .refine(
    (content) => content.trim().length > 0 && !content.includes("\0"),
    "计划正文必须是非空文本。",
  );
export const sessionPlanDocumentSchema = sessionPlanSchema.extend({ content: planContentSchema });
export type SessionPlanDocument = z.infer<typeof sessionPlanDocumentSchema>;
export const sessionPlanResponseSchema = z.object({ plan: sessionPlanDocumentSchema }).strict();

/** 保存和实施均校验正文版本，拒绝覆盖或执行已发生变化的计划。 */
export const saveSessionPlanRequestSchema = z
  .object({
    title: sessionPlanSchema.shape.title,
    content: planContentSchema,
    expectedRevision: sessionPlanSchema.shape.revision,
  })
  .strict();
export type SaveSessionPlanRequest = z.infer<typeof saveSessionPlanRequestSchema>;
export const executeSessionPlanRequestSchema = z
  .object({ expectedRevision: sessionPlanSchema.shape.revision })
  .strict();
export type ExecuteSessionPlanRequest = z.infer<typeof executeSessionPlanRequestSchema>;
