import { z } from "zod";
import {
  runtimeRecordIdSchema,
  sessionEntryReferenceSchema,
  toolInvocationSummarySchema,
} from "./session-runtime.js";

/** A pinned presentation of a real batch call; it cannot resume execution or restore approval. */
export const imageInvocationReferenceSchema = z
  .object({
    atRecordId: runtimeRecordIdSchema,
    parent: toolInvocationSummarySchema,
    input: z
      .object({ kind: z.enum(["assistant", "custom"]), entry: sessionEntryReferenceSchema })
      .strict(),
    children: z
      .array(
        z
          .object({
            call: toolInvocationSummarySchema,
            createdSeq: runtimeRecordIdSchema,
            result: sessionEntryReferenceSchema.nullable(),
          })
          .strict(),
      )
      .max(4),
  })
  .strict()
  .superRefine((value, context) => {
    const parent = value.parent;
    const entries = [
      value.input.entry,
      ...value.children.flatMap((child) => (child.result ? [child.result] : [])),
    ];
    const ids = new Set<string>();
    let previous = 0n;
    const invalidChild = value.children.some((child) => {
      const invalid =
        ids.has(child.call.id) ||
        child.call.id === parent.id ||
        child.call.sessionId !== parent.sessionId ||
        child.call.runId !== parent.runId ||
        child.call.messageId !== parent.messageId ||
        child.call.parentInvocationId !== parent.id ||
        child.call.toolName !== "generate_image" ||
        BigInt(child.createdSeq) <= previous ||
        (child.call.finishedAt !== null && child.result === null);
      ids.add(child.call.id);
      previous = BigInt(child.createdSeq);
      return invalid;
    });
    if (
      parent.runId === null ||
      parent.toolName !== "generate_images" ||
      invalidChild ||
      (value.input.kind === "assistant" &&
        (parent.parentInvocationId !== null || value.input.entry.id !== parent.messageId)) ||
      entries.some(
        (entry) =>
          entry.sessionId !== parent.sessionId || BigInt(entry.recordId) > BigInt(value.atRecordId),
      )
    )
      context.addIssue({ code: "custom", message: "图片批次引用的调用、顺序或正文范围无效。" });
  });
export type ImageInvocationReference = z.infer<typeof imageInvocationReferenceSchema>;
export type ImageInvocationChildReference = ImageInvocationReference["children"][number];
