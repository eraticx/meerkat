import { z } from "zod";

import { piJsonValueSchema } from "./pi-wire-messages.js";
import { piSessionEntrySchema } from "./pi-wire-sessions.js";

const opaqueId = z.string().min(1).max(256);

/** Lossless SQLite INTEGER cursor; zero means before the first committed record. */
export const runtimeCursorSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .max(19)
  .refine(
    (value) => /^\d+$/.test(value) && value.length <= 19 && BigInt(value) <= 9223372036854775807n,
    "Cursor exceeds the SQLite INTEGER range.",
  );

/** A committed record or sequence number is always positive. */
export const runtimeRecordIdSchema = runtimeCursorSchema.refine((value) => value !== "0");

/** Shared byte budgets for native bodies and durable replay; references keep every selected identity in the page. */
export const SESSION_ENTRY_INLINE_BYTE_LIMIT = 16 * 1024;
export const RUNTIME_PAGE_BYTE_LIMIT = 512 * 1024;
export const SESSION_ENTRY_CHUNK_BYTE_LIMIT = 256 * 1024;

/** An immutable native body omitted from the inline page, resolved by exact Session/Entry/record identity. */
export const sessionEntryReferenceSchema = z
  .object({
    sessionId: opaqueId,
    id: z.string().min(1),
    parentId: z.string().nullable(),
    recordId: runtimeRecordIdSchema,
    byteLength: z.number().int().positive().safe(),
  })
  .strict();
export type SessionEntryReference = z.infer<typeof sessionEntryReferenceSchema>;

/** Present together when a page contains referenced bodies; order includes both inline and referenced IDs. */
export const sessionEntryPageReferenceFields = {
  entryReferences: z.array(sessionEntryReferenceSchema).max(256).optional(),
  entryOrder: z.array(z.string().min(1)).max(256).optional(),
};

/** One bounded slice of immutable native JSON; byte offsets allow UTF-8 decoding across slices. */
export const sessionEntryChunkSchema = z
  .object({
    entryId: opaqueId,
    recordId: runtimeRecordIdSchema,
    offset: z.number().int().nonnegative().safe(),
    byteLength: z.number().int().positive().safe(),
    data: z
      .string()
      .max(350_000)
      .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
    nextOffset: z.number().int().positive().safe().nullable(),
  })
  .strict();

export const RUN_STATUSES = [
  "pending",
  "running",
  "waiting_approval",
  "waiting_input",
  "cancelling",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
] as const;
export const ACTIVE_RUN_STATUSES = RUN_STATUSES.slice(0, 5);
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

/** One accepted question; its opaque Pi input Entry ID is scoped by sessionId. */
export const runHandleSchema = z
  .object({ id: opaqueId, sessionId: opaqueId, status: runStatusSchema })
  .strict();
/** Run 摘要包含取消意图或终态的稳定业务结果码，正常运行及正常完成时为空。 */
export const runSummarySchema = runHandleSchema.extend({
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  resultCode: z.string().min(1).nullable(),
});
export type RunHandle = z.infer<typeof runHandleSchema>;
export type RunSummary = z.infer<typeof runSummarySchema>;

/** Queue acceptance does not promise that Pi has consumed an input or created a Run. */
export const runAcceptanceSchema = z
  .object({
    disposition: z.enum(["accepted", "queued", "handled"]),
    run: runHandleSchema.nullable(),
  })
  .strict()
  .refine((value) => value.disposition !== "accepted" || value.run !== null)
  .refine((value) => value.disposition !== "handled" || value.run === null);
export type RunAcceptance = z.infer<typeof runAcceptanceSchema>;

export const TOOL_INVOCATION_STATUSES = [
  "pending",
  "waiting_approval",
  "waiting_input",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "unknown",
] as const;
export const toolInvocationStatusSchema = z.enum(TOOL_INVOCATION_STATUSES);
export type ToolInvocationStatus = z.infer<typeof toolInvocationStatusSchema>;

/** Control facts for a call; input and result bodies are resolved through its events. */
export const toolInvocationSummarySchema = z
  .object({
    id: opaqueId,
    sessionId: opaqueId,
    runId: opaqueId.nullable(),
    messageId: opaqueId,
    toolCallId: z.string().min(1),
    toolName: z.string().min(1),
    parentInvocationId: opaqueId.nullable(),
    status: toolInvocationStatusSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    startedAt: z.iso.datetime().nullable(),
    finishedAt: z.iso.datetime().nullable(),
  })
  .strict();
export const toolInvocationDetailSchema = toolInvocationSummarySchema.extend({
  input: piJsonValueSchema.nullable(),
  result: piJsonValueSchema.nullable(),
  inputAvailability: z.enum(["declared", "confirmed", "missing"]),
  resultAvailability: z.enum(["pending", "available", "missing"]),
});
export type ToolInvocationSummary = z.infer<typeof toolInvocationSummarySchema>;
export type ToolInvocationDetail = z.infer<typeof toolInvocationDetailSchema>;

export const TOOL_APPROVAL_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "cancelled",
  "expired",
] as const;
export const toolApprovalStatusSchema = z.enum(TOOL_APPROVAL_STATUSES);
export type ToolApprovalStatus = z.infer<typeof toolApprovalStatusSchema>;

/** Durable human decision; it never grants execution outside its live Host operation. */
export const toolApprovalSchema = z
  .object({
    id: opaqueId,
    toolInvocationId: opaqueId,
    status: toolApprovalStatusSchema,
    requestedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime().nullable(),
    resolvedAt: z.iso.datetime().nullable(),
    /** 审批结果码；等待中或正常人工批准、拒绝时为空。 */
    resultCode: z.string().min(1).nullable(),
    summary: z.string(),
  })
  .strict();
export const toolApprovalDecisionSchema = z
  .object({ decision: z.enum(["approve", "reject"]) })
  .strict();
export type ToolApproval = z.infer<typeof toolApprovalSchema>;
export type ToolApprovalDecision = z.infer<typeof toolApprovalDecisionSchema>;

export const TOOL_INPUT_ENTRY_TYPE = "custom.tool.input";
export const TOOL_RESULT_ENTRY_TYPE = "custom.tool.result";

const customCallIdentity = {
  version: z.literal(1),
  sessionId: opaqueId,
  runId: opaqueId,
  invocationId: opaqueId,
  messageId: opaqueId,
  toolCallId: z.string().min(1),
};

/** Reads a native tool body's identity without decoding or copying its input/result payload. */
export const toolEntryIdentitySchema = z.object(customCallIdentity);
export type ToolEntryIdentity = z.infer<typeof toolEntryIdentitySchema>;

/** Native Custom Entries retain exact child/preprocessed inputs outside model context. */
export const toolInputEntryDataSchema = z
  .object({ ...customCallIdentity, input: piJsonValueSchema })
  .strict();
export const toolResultEntryDataSchema = z
  .object({ ...customCallIdentity, result: piJsonValueSchema })
  .strict();

export const listRunsResponseSchema = z
  .object({ runs: z.array(runSummarySchema), nextCursor: z.string().nullable() })
  .strict();
export const runResponseSchema = z.object({ run: runSummarySchema }).strict();
export const listToolInvocationsResponseSchema = z
  .object({
    toolInvocations: z.array(toolInvocationSummarySchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
/** Exact metadata batches share a read watermark; no input or result body is included. */
export const toolInvocationIdsSchema = z.array(opaqueId).min(1).max(32);
export const toolInvocationBatchSchema = z
  .object({
    toolInvocations: z.array(toolInvocationSummarySchema).max(32),
    bindings: z
      .array(
        z
          .object({
            invocationId: opaqueId,
            inputEntryId: opaqueId,
            resultEntryId: opaqueId.nullable(),
          })
          .strict(),
      )
      .max(32),
    latestRecordId: runtimeRecordIdSchema.nullable(),
  })
  .strict();
export type ToolInvocationBatch = z.infer<typeof toolInvocationBatchSchema>;
export const unfinishedToolInvocationPageSchema = listToolInvocationsResponseSchema.extend({
  latestRecordId: runtimeRecordIdSchema.nullable(),
});
export const toolInvocationResponseSchema = z
  .object({ toolInvocation: toolInvocationDetailSchema })
  .strict();
export const toolApprovalResponseSchema = z.object({ approval: toolApprovalSchema }).strict();

/** Run-native body pages use database record cursors, independently of Session Entry-ID cursors. */
export const runEntryPageSchema = z
  .object({
    entries: z.array(piSessionEntrySchema),
    ...sessionEntryPageReferenceFields,
    nextCursor: runtimeRecordIdSchema.nullable(),
  })
  .strict();
export const runApprovalPageSchema = z
  .object({
    approvals: z.array(toolApprovalSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
