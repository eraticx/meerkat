import { z } from "zod";
import {
  runSummarySchema,
  runtimeRecordIdSchema,
  sessionEntryReferenceSchema,
} from "./session-runtime.js";
import {
  runDraftPageSchema,
  runSnapshotSchema,
  sessionRuntimeEventSchema,
  streamPreviewSchema,
} from "./session-events.js";
import {
  sessionMessageQueueSchema,
  sessionPerformanceSchema,
  sessionSnapshotSchema,
  sessionStateSchema,
} from "./sessions.js";
import { sessionUiRequestSchema } from "./session-ui.js";
import { piAgentSessionEventSchema } from "./pi-wire-events.js";
import { piExtensionErrorSchema } from "./pi-wire-ui.js";
import { piJsonValueSchema } from "./pi-wire-messages.js";

const id = z.string().min(1);

/** Transient tool state omits canonical arguments; absent preview data must not replace a saved input or result. */
export const toolProgressSchema = z
  .object({
    type: z.enum(["tool_execution_start", "tool_execution_update"]),
    toolCallId: id,
    toolName: id,
    parentToolCallId: id.optional(),
    partialResult: piJsonValueSchema.optional(),
  })
  .strict();
export type ToolProgress = z.infer<typeof toolProgressSchema>;

/** Durable Session control view; native history and product state are read through their own snapshots. */
export const sessionRuntimeSnapshotSchema = z
  .object({
    sessionId: id,
    activeRun: runSummarySchema.nullable(),
    latestRecordId: runtimeRecordIdSchema.nullable(),
    previews: z.array(streamPreviewSchema),
    draft: runDraftPageSchema.nullable(),
    product: sessionSnapshotSchema.optional(),
  })
  .strict()
  .superRefine((snapshot, context) => {
    const { activeRun, draft } = snapshot;
    if (
      (activeRun && activeRun.sessionId !== snapshot.sessionId) ||
      (snapshot.product &&
        (snapshot.product.session.sessionId !== snapshot.sessionId ||
          snapshot.product.latestRecordId !== snapshot.latestRecordId)) ||
      snapshot.previews.some(
        (preview) => preview.sessionId !== snapshot.sessionId || preview.runId !== activeRun?.id,
      ) ||
      (draft && (draft.sessionId !== snapshot.sessionId || draft.runId !== activeRun?.id))
    ) {
      context.addIssue({ code: "custom", message: "Session snapshot scopes do not match." });
    }
  });
export type SessionRuntimeSnapshot = z.infer<typeof sessionRuntimeSnapshotSchema>;

/** Product/UI/progress frames are transient; text uses the separate response/offset preview contract. */
export const sessionLiveFrameSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("entry_reference"), data: sessionEntryReferenceSchema }).strict(),
  z.object({ event: z.literal("tool_progress"), data: toolProgressSchema }).strict(),
  z.object({ event: z.literal("state"), data: sessionStateSchema }).strict(),
  z.object({ event: z.literal("queue"), data: sessionMessageQueueSchema }).strict(),
  // 统计独立补发，不替换历史、草稿或推进持久事件水位。
  z.object({ event: z.literal("performance"), data: sessionPerformanceSchema }).strict(),
  z
    .object({
      event: z.literal("pi"),
      data: piAgentSessionEventSchema.refine(
        (event) =>
          ![
            "message_update",
            "message_end",
            "tool_execution_start",
            "tool_execution_update",
            "tool_execution_end",
            "turn_end",
            "agent_end",
            "entry_appended",
            "queue_update",
          ].includes(event.type),
      ),
    })
    .strict(),
  z.object({ event: z.literal("extension_ui"), data: sessionUiRequestSchema }).strict(),
  z.object({ event: z.literal("extension_error"), data: piExtensionErrorSchema }).strict(),
]);
export type SessionLiveFrame = z.infer<typeof sessionLiveFrameSchema>;
export const runtimeLiveFrameSchema = z
  .object({
    sessionId: id,
    runId: id.nullable(),
    toolInvocationId: id.nullable(),
    /** 工具进度必须提供声明 Assistant 的精确身份；其他帧省略。 */
    messageId: id.optional(),
    atRecordId: runtimeRecordIdSchema.nullable(),
    frame: sessionLiveFrameSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.frame.event === "tool_progress" &&
      (!value.runId || !value.toolInvocationId || !value.messageId)
    )
      context.addIssue({
        code: "custom",
        message: "Tool progress requires its durable invocation identity.",
      });
    if (value.frame.event === "state" && value.frame.data.session.sessionId !== value.sessionId)
      context.addIssue({ code: "custom", message: "Product state belongs to another Session." });
    if (value.frame.event === "entry_reference" && value.frame.data.sessionId !== value.sessionId)
      context.addIssue({ code: "custom", message: "Native reference belongs to another Session." });
  });
export type RuntimeLiveFrame = z.infer<typeof runtimeLiveFrameSchema>;

/** Only committed frames advance an SSE cursor; transient product frames never acquire a durable ID. */
export const runtimeStreamFrameSchema = z.discriminatedUnion("event", [
  z.object({ event: z.literal("run_snapshot"), data: runSnapshotSchema }).strict(),
  z.object({ event: z.literal("session_snapshot"), data: sessionRuntimeSnapshotSchema }).strict(),
  z.object({ event: z.literal("committed"), data: sessionRuntimeEventSchema }).strict(),
  z.object({ event: z.literal("preview"), data: streamPreviewSchema }).strict(),
  z.object({ event: z.literal("live"), data: runtimeLiveFrameSchema }).strict(),
]);
export type RuntimeStreamFrame = z.infer<typeof runtimeStreamFrameSchema>;
