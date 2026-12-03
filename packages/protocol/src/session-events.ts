import { z } from "zod";

import {
  runStatusSchema,
  runSummarySchema,
  runtimeRecordIdSchema,
  toolApprovalSchema,
  toolInvocationStatusSchema,
  runEntryPageSchema,
  runApprovalPageSchema,
  listToolInvocationsResponseSchema,
} from "./session-runtime.js";

const id = z.string().min(1);
const version = { version: z.literal(1) };
const entry = z.object({ ...version, entryId: id }).strict();
const runEnd = z.object({ ...version, resultCode: id.nullable() }).strict();
const binding = z.object({ ...version, messageId: id, toolCallId: id, entryId: id }).strict();
const response = z.object({ ...version, responseKey: runtimeRecordIdSchema }).strict();
const envelope = {
  id: runtimeRecordIdSchema,
  sessionId: id,
  runId: id.nullable(),
  toolInvocationId: id.nullable(),
  seq: runtimeRecordIdSchema.nullable(),
  createdAt: z.iso.datetime(),
};

/** Text offsets use UTF-16 code units, matching JavaScript and the Desktop reducer. */
export const streamDeltaSchema = z
  .object({
    ...version,
    responseKey: runtimeRecordIdSchema,
    contentIndex: z.number().int().nonnegative(),
    startOffset: z.number().int().nonnegative(),
    endOffset: z.number().int().nonnegative(),
    delta: z.string(),
  })
  .strict()
  .refine((value) => value.endOffset === value.startOffset + value.delta.length);

function event<T extends string, S extends z.ZodType>(type: T, data: S) {
  return z.object({ ...envelope, type: z.literal(type), data }).strict();
}

const eventPayloadSchema = z.discriminatedUnion("type", [
  event("run.created", entry.extend({ registration: z.enum(["new", "historical"]) })),
  event("run.reopened", entry.extend({ targetEntryId: id })),
  event(
    "run.status_changed",
    z.object({ ...version, previousStatus: runStatusSchema, status: runStatusSchema }).strict(),
  ),
  event("run.cancel_requested", runEnd),
  event("run.completed", runEnd),
  event("run.failed", runEnd),
  event("run.cancelled", runEnd),
  event("run.interrupted", runEnd),
  event("model.request_started", z.object({ ...version, provider: id, modelId: id }).strict()),
  event("model.request_finished", response.extend({ stopReason: id, entryId: id.nullable() })),
  event("model.text_delta", streamDeltaSchema),
  event("model.reasoning_delta", streamDeltaSchema),
  event("model.retry", response.extend({ attempt: z.number().int().positive() })),
  event("model.output_discarded", response),
  event("message.committed", entry.extend({ responseKey: runtimeRecordIdSchema.nullable() })),
  event("tool.created", binding),
  event("tool.input_committed", binding),
  event("tool.result_committed", binding),
  event(
    "tool.status_changed",
    z
      .object({
        ...version,
        messageId: id,
        toolCallId: id,
        previousStatus: toolInvocationStatusSchema,
        status: toolInvocationStatusSchema,
      })
      .strict(),
  ),
  event("tool.completed", z.object({ ...version, messageId: id, toolCallId: id }).strict()),
  event("approval.requested", z.object({ ...version, approval: toolApprovalSchema }).strict()),
  event("approval.resolved", z.object({ ...version, approval: toolApprovalSchema }).strict()),
  event("question.requested", z.object({ ...version, requestId: id }).strict()),
  event("question.resolved", z.object({ ...version, requestId: id }).strict()),
  event(
    "question.cancelled",
    z.object({ ...version, requestId: id, reasonCode: id.optional() }).strict(),
  ),
  event("context.compacting", z.object(version).strict()),
  event("context.compacted", entry),
  event("context.compaction_failed", z.object({ ...version, reasonCode: id }).strict()),
  event(
    "session.history_replaced",
    z.object({ ...version, targetEntryId: id, parentEntryId: id.nullable() }).strict(),
  ),
  event("session.settings_changed", z.object({ ...version, leafId: id.nullable() }).strict()),
  event("session.forked", entry.extend({ sourceSessionId: id })),
  event("session.compacting", z.object(version).strict()),
  event("session.compacted", entry),
  event("session.compaction_failed", z.object({ ...version, reasonCode: id }).strict()),
]);

/** 公开事件类型清单，供业务查询筛选使用；新增类型无需变更数据库索引。 */
export const PUBLIC_RUNTIME_EVENT_TYPES = eventPayloadSchema.options.map(
  (schema) => schema.shape.type.value,
);
/** 每调用每类至多一条的正文关联；唯一性与幂等由后端同步写事务保障。 */
export const TOOL_BINDING_EVENT_TYPES = [
  "tool.created",
  "tool.input_committed",
  "tool.result_committed",
] as const;

/** 仅包含已提交的公开事件；原生 Pi 记录不作为公开帧。 */
export const sessionRuntimeEventSchema = eventPayloadSchema.superRefine((value, context) => {
  const sessionScoped = value.type.startsWith("session.");
  if (sessionScoped !== (value.runId === null && value.seq === null)) {
    context.addIssue({ code: "custom", message: "Event cursor scope does not match its type." });
  }
  if (!sessionScoped && (value.runId === null || value.seq === null)) {
    context.addIssue({ code: "custom", message: "Run events require a Run and sequence." });
  }
  const toolScoped = value.type.startsWith("tool.") || value.type.startsWith("approval.");
  const question = value.type.startsWith("question.");
  if (
    (toolScoped && value.toolInvocationId === null) ||
    (!toolScoped && !question && value.toolInvocationId !== null)
  ) {
    context.addIssue({ code: "custom", message: "Event tool ownership does not match its type." });
  }
  if (
    value.type.startsWith("approval.") &&
    "approval" in value.data &&
    value.data.approval.toolInvocationId !== value.toolInvocationId
  ) {
    context.addIssue({ code: "custom", message: "Approval belongs to another tool call." });
  }
});
export type SessionRuntimeEvent = z.infer<typeof sessionRuntimeEventSchema>;
export type RuntimeEventType = SessionRuntimeEvent["type"];
type EventPayload<E extends { type: string; data: unknown }> = E extends unknown
  ? Pick<E, "type" | "data">
  : never;
export type RuntimeEventPayload = EventPayload<SessionRuntimeEvent>;

/** Immediate preview has no committed ID or sequence and cannot advance a replay cursor. */
export const streamPreviewSchema = z
  .object({
    sessionId: id,
    runId: id,
    type: z.enum(["model.text_delta", "model.reasoning_delta"]),
    data: streamDeltaSchema,
  })
  .strict();
export type StreamPreview = z.infer<typeof streamPreviewSchema>;

export const runtimeEventPageSchema = z
  .object({
    events: z.array(sessionRuntimeEventSchema),
    nextCursor: runtimeRecordIdSchema.nullable(),
  })
  .strict();

/** A pinned page of one unfinished response; offsets, not this page's cursor, merge display text. */
export const runDraftPageSchema = z
  .object({
    sessionId: id,
    runId: id,
    responseKey: runtimeRecordIdSchema,
    latestEventSeq: runtimeRecordIdSchema,
    deltas: z.array(streamPreviewSchema),
    nextCursor: z.string().nullable(),
  })
  .strict()
  .superRefine((page, context) => {
    if (
      page.deltas.some(
        (delta) =>
          delta.sessionId !== page.sessionId ||
          delta.runId !== page.runId ||
          delta.data.responseKey !== page.responseKey,
      )
    ) {
      context.addIssue({ code: "custom", message: "Draft delta belongs to another response." });
    }
  });
export type RunDraftPage = z.infer<typeof runDraftPageSchema>;
export const runDraftResponseSchema = z.object({ draft: runDraftPageSchema.nullable() }).strict();
export const runSnapshotSchema = z
  .object({
    run: runSummarySchema,
    latestRecordId: runtimeRecordIdSchema.nullable(),
    latestEventSeq: runtimeRecordIdSchema.nullable(),
    previews: z.array(streamPreviewSchema),
    draft: runDraftPageSchema.nullable(),
    entries: runEntryPageSchema,
    toolInvocations: listToolInvocationsResponseSchema,
    approvals: runApprovalPageSchema,
  })
  .strict()
  .superRefine((snapshot, context) => {
    const { run, draft } = snapshot;
    if (
      snapshot.previews.some(
        (preview) => preview.sessionId !== run.sessionId || preview.runId !== run.id,
      ) ||
      snapshot.toolInvocations.toolInvocations.some(
        (call) => call.sessionId !== run.sessionId || call.runId !== run.id,
      ) ||
      (draft &&
        (draft.sessionId !== run.sessionId ||
          draft.runId !== run.id ||
          draft.latestEventSeq !== snapshot.latestEventSeq))
    ) {
      context.addIssue({
        code: "custom",
        message: "Run snapshot scopes or watermarks do not match.",
      });
    }
  });
export type RunSnapshot = z.infer<typeof runSnapshotSchema>;
