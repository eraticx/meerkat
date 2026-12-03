import { z } from "zod";
import { compactUuidSchema } from "./uuid.js";
import { imageOperationSchema } from "./image-capabilities.js";
import {
  imageAspectRatioSchema,
  imageResolutionSchema,
  imageExecutionSnapshotSchema,
} from "./image-output.js";
import { imageItemSchema } from "./image-generation.js";

const inputFields = {
  prompt: z.string().trim().min(1).max(100_000),
  operation: imageOperationSchema,
  providerId: compactUuidSchema,
  modelId: z.string().trim().min(1),
  sourceAttachmentId: compactUuidSchema.optional(),
  aspectRatio: imageAspectRatioSchema.optional(),
  resolution: imageResolutionSchema.optional(),
};
const input = z.object(inputFields).strict();
function checkSource(value: z.infer<typeof input>, context: z.RefinementCtx): void {
  if ((value.operation !== "text-to-image") !== Boolean(value.sourceAttachmentId))
    context.addIssue({ code: "custom", message: "图生图和编辑必须提供来源，文生图不能提供来源。" });
}

/** Fully resolved execution input; no page request identity or style template is required. */
export const imageSingleInputSchema = input.superRefine(checkSource);
export const imageBatchInputSchema = input
  .extend({ count: z.number().int().min(1).max(4) })
  .superRefine(checkSource);
export type ImageSingleInput = z.infer<typeof imageSingleInputSchema>;
export type ImageBatchInput = z.infer<typeof imageBatchInputSchema>;

/** Public arguments may omit defaults; the Backend resolves them before policy and dispatch. */
export const imageToolArgumentsSchema = input.partial({ providerId: true, modelId: true }).extend({
  count: z.number().int().min(1).max(4).optional(),
  aspectRatio: imageAspectRatioSchema.nullable().optional(),
  resolution: imageResolutionSchema.nullable().optional(),
});
export const imageSingleArgumentsSchema = imageToolArgumentsSchema.omit({ count: true });

const base = {
  type: z.literal("meerkat.image-result.v1"),
  originSessionId: z.string().min(1),
  // Recovery never invents the old provider configuration when no final result was committed.
  executionSnapshot: imageExecutionSnapshotSchema.nullable(),
  stopped: z.boolean(),
};
const terminalItem = imageItemSchema.extend({
  state: z.enum(["succeeded", "failed", "unknown", "not_started"]),
});
/** v1 单项执行结果，终态必须与唯一图片项一致。 */
export const imageSingleResultSchema = z
  .object({
    ...base,
    kind: z.literal("single"),
    input: imageSingleInputSchema,
    outcome: z.enum(["succeeded", "failed", "unknown", "not_started"]),
    item: terminalItem,
  })
  .strict()
  .refine((value) => value.item.itemIndex === 0 && value.outcome === value.item.state);
export const imageBatchItemSchema = terminalItem.extend({
  childInvocationId: z.string().min(1).nullable(),
  resultEntryId: z.string().min(1).nullable(),
});
/** v1 批次执行结果，按冻结的数量和顺序关联真实子调用。 */
export const imageBatchResultSchema = z
  .object({
    ...base,
    kind: z.literal("batch"),
    input: imageBatchInputSchema,
    outcome: z.enum(["succeeded", "partial", "failed", "unknown", "not_started", "stopped"]),
    items: z.array(imageBatchItemSchema).min(1).max(4),
  })
  .strict()
  .refine(
    (value) =>
      value.items.length === value.input.count &&
      value.items.every((item, index) => item.itemIndex === index),
  );
export const imageGenerationResultSchema = z.discriminatedUnion("kind", [
  imageSingleResultSchema,
  imageBatchResultSchema,
]);
export type ImageSingleResult = z.infer<typeof imageSingleResultSchema>;
export type ImageBatchItem = z.infer<typeof imageBatchItemSchema>;
export type ImageBatchResult = z.infer<typeof imageBatchResultSchema>;
export type ImageGenerationResult = z.infer<typeof imageGenerationResultSchema>;
