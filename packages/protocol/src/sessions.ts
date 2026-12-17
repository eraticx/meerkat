import { z } from "zod";

import { worktreePathSchema } from "./worktrees.js";
import { permissionModeSchema } from "./permissions.js";
import { piThinkingLevelSchema } from "./pi-wire-common.js";
import {
  piAssistantMessageSchema,
  piSessionEntrySchema,
  piSessionTreeNodeSchema,
} from "./pi-wire.js";
import { compactUuidSchema } from "./uuid.js";
import { leadingContinuationSchema } from "./continuation.js";
import { sessionModeSchema } from "./planning.js";
import { sessionUiRequestSchema, sessionUiResponseSchema } from "./session-ui.js";
import { sessionPlanPageSchema } from "./session-plan-page.js";
import { imageRequestSchema, imageRequestStateSchema } from "./image-generation.js";
import {
  runSummarySchema,
  runtimeRecordIdSchema,
  sessionEntryPageReferenceFields,
} from "./session-runtime.js";
import { streamPreviewSchema } from "./session-events.js";
import { sessionTaskGroupSchema } from "./session-tasks.js";

export const sessionModelSchema = z
  .object({ provider: compactUuidSchema, modelId: z.string().min(1) })
  .strict();

/** Product metadata for Session lists and controls; branch cursors belong to snapshots and history. */
export const sessionSchema = z
  .object({
    sessionId: z.string().min(1),
    name: z.string().min(1).nullable(),
    projectId: compactUuidSchema.nullable(),
    /** Canonical work directory override; null uses the project or isolated Session directory. */
    workDirectory: worktreePathSchema.nullable(),
    agentId: compactUuidSchema,
    permissionMode: permissionModeSchema,
    sortOrder: z.number().int(),
    /** 在全局置顶会话区展示，保留项目归属及持久化的手动顺序。 */
    pinned: z.boolean(),
    archived: z.boolean(),
    model: sessionModelSchema.nullable(),
    thinkingLevel: piThinkingLevelSchema,
    /** 当前分支的工作模式；列表直接读取持久化投影，无需加载会话内容。 */
    mode: sessionModeSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export const createSessionRequestSchema = z
  .object({
    projectId: compactUuidSchema.nullable().optional(),
    workDirectory: worktreePathSchema.nullable().optional(),
    agentId: compactUuidSchema.optional(),
    permissionMode: permissionModeSchema.optional(),
    mode: sessionModeSchema.optional(),
    /** 会话仅选择聊天模型，图片模型冻结在每条图片请求中。 */
    providerId: compactUuidSchema,
    modelId: z.string().min(1),
    thinkingLevel: piThinkingLevelSchema.optional(),
  })
  .strict();

export const createSessionResponseSchema = z.object({ session: sessionSchema }).strict();
export const listSessionsResponseSchema = z.object({ sessions: z.array(sessionSchema) }).strict();

/** 原子替换一个项目（null 表示独立会话）中包含归档项的完整会话顺序。 */
export const reorderSessionsRequestSchema = z
  .object({
    projectId: compactUuidSchema.nullable(),
    sessionIds: z
      .array(z.string().min(1))
      .max(10_000)
      .refine((ids) => new Set(ids).size === ids.length, "Session IDs must be unique."),
  })
  .strict();
export type ReorderSessionsRequest = z.infer<typeof reorderSessionsRequestSchema>;

/** 会话列表的轻量运行状态；只包含当前后端内存中正在运行的会话 ID。 */
export const sessionRuntimeStatusResponseSchema = z
  .object({ activeSessionIds: z.array(z.string().min(1)) })
  .strict();

/** 当前会话最近 20 次有效模型调用的平均首 token 耗时与平均速度；两个指标独立筛选，无样本时为 null。 */
export const sessionPerformanceSchema = z
  .object({
    /** 首 token 耗时按窗口内有效调用取平均，包含工具名称输出，不要求提供输出 token 用量。 */
    averageFirstTokenMs: z.number().nonnegative().nullable(),
    /** 窗口内有效样本的累计总输出 token（含推理）/ 累计整次调用耗时（调用开始到消息结束，含首 token 等待）；缺少输出用量的调用跳过。 */
    tokensPerSecond: z.number().nonnegative().nullable(),
  })
  .strict();
export type SessionPerformance = z.infer<typeof sessionPerformanceSchema>;

/** 进程内待发消息的身份与预览，入队时分配 ID，尚无对应的 Pi Entry。 */
export const queuedSessionMessageSchema = z
  .object({ id: compactUuidSchema, text: z.string() })
  .strict();
export type QueuedSessionMessage = z.infer<typeof queuedSessionMessageSchema>;

/** 每个队列独立保持 Pi 的发送顺序。 */
export const sessionMessageQueueSchema = z
  .object({
    steering: z.array(queuedSessionMessageSchema),
    followUp: z.array(queuedSessionMessageSchema),
  })
  .strict();
export type SessionMessageQueue = z.infer<typeof sessionMessageQueueSchema>;

export const sessionSnapshotSchema = z
  .object({
    session: sessionSchema,
    /** Run 与记录水位共享状态及历史页的读视图。 */
    activeRun: runSummarySchema.nullable(),
    latestRecordId: runtimeRecordIdSchema.nullable(),
    /** Only the bounded uncommitted tail, with offsets; not a second saved Assistant body. */
    previews: z.array(streamPreviewSchema).optional(),
    entries: z.array(piSessionEntrySchema),
    ...sessionEntryPageReferenceFields,
    /** 直接从任务组表读取；优先 active，其次最近 paused，无记录时为 null。 */
    currentTaskGroup: sessionTaskGroupSchema.nullable(),
    /** Image states for this history window; later state/page windows merge by originSessionId/requestId. */
    imageRequests: z.array(imageRequestStateSchema).optional(),
    /** Opaque history token; pass through unchanged with this snapshot's leaf, never compare to an Entry ID. */
    historyCursor: z.string().nullable(),
    leadingContinuation: leadingContinuationSchema.nullable(),
    leafId: z.string().nullable(),
    isStreaming: z.boolean(),
    isCompacting: z.boolean(),
    streamingMessage: piAssistantMessageSchema.nullable(),
    ...sessionMessageQueueSchema.shape,
    pendingToolCallIds: z.array(z.string()),
    pendingUiRequest: sessionUiRequestSchema.nullable(),
    /** Recoverable automatic-title failure shown without exposing provider output. */
    titleGenerationError: z.string().nullable(),
    /** 当前分支的工作模式。 */
    mode: sessionModeSchema,
    currentPlanId: compactUuidSchema.nullable(),
    /** First bounded metadata page. Omission in a live state preserves the previously loaded plan window. */
    planPage: sessionPlanPageSchema.optional(),
    /** 基于当前可用 Trace 样本的性能统计，受采集开关、丢弃及保留期影响。 */
    performance: sessionPerformanceSchema.optional(),
    /** 当前完整分支从第二次有效成功模型调用起的累计输入 token 缓存命中率；无样本为 null。 */
    cacheHitPercentage: z.number().min(0).max(100).nullable().optional(),
  })
  .strict();

/** Lightweight authoritative runtime state, sent without retransmitting message history. */
export const sessionStateSchema = sessionSnapshotSchema.omit({
  entries: true,
  entryReferences: true,
  entryOrder: true,
  historyCursor: true,
  leadingContinuation: true,
});
export type SessionState = z.infer<typeof sessionStateSchema>;

/** One immutable branch page; pass opaque nextCursor as `before` with this page's fixed leafId. */
export const sessionHistorySchema = z
  .object({
    /** Optional states touching this page; merge with loaded cards instead of replacing the collection. */
    imageRequests: z.array(imageRequestStateSchema).optional(),
    entries: z.array(piSessionEntrySchema),
    ...sessionEntryPageReferenceFields,
    leafId: z.string().nullable(),
    /** 固定分支及锚点的签名证明。 */
    nextCursor: z.string().nullable(),
    leadingContinuation: leadingContinuationSchema.nullable(),
  })
  .strict();
export type SessionHistory = z.infer<typeof sessionHistorySchema>;

export const sessionEntriesResponseSchema = z
  .object({
    entries: z.array(piSessionEntrySchema),
    ...sessionEntryPageReferenceFields,
    leafId: z.string().nullable(),
    /** Pass as since to continue append-order pagination. */
    nextCursor: z.string().nullable(),
  })
  .strict();

export const sessionTreeResponseSchema = z
  .object({ tree: z.array(piSessionTreeNodeSchema), leafId: z.string().nullable() })
  .strict();

export const updateSessionRequestSchema = z
  .object({
    projectId: compactUuidSchema.nullable().optional(),
    workDirectory: worktreePathSchema.nullable().optional(),
    agentId: compactUuidSchema.optional(),
    permissionMode: permissionModeSchema.optional(),
    sortOrder: z.number().int().optional(),
    /** 仅更新导航置顶状态，不加载或中断会话。 */
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one Session field is required.");

export const setSessionNameRequestSchema = z
  .object({ name: z.string().trim().min(1).max(100) })
  .strict();

/** 单条引用摘录及可选内联批注；兼容旧版纯字符串引用。 */
export const quotedReferenceSchema = z
  .object({
    text: z.string().min(1).max(1_000_000),
    comment: z.string().trim().min(1).max(1_000_000).optional(),
  })
  .strict();

export const quotedReferenceEntrySchema = z.union([
  z.string().min(1).max(1_000_000),
  quotedReferenceSchema,
]);

export type QuotedReference = z.infer<typeof quotedReferenceSchema>;
export type QuotedReferenceEntry = z.infer<typeof quotedReferenceEntrySchema>;

/** 将协议中的纯字符串或结构化引用统一归一化为 `{ text, comment? }`。 */
export function normalizeQuotedReference(entry: QuotedReferenceEntry): QuotedReference {
  if (typeof entry === "string") return { text: entry };
  const comment = entry.comment?.trim();
  return comment ? { text: entry.text, comment } : { text: entry.text };
}

/** 判断引用消息是否具备可发送的用户指令（总正文非空或至少一条引用带批注）。 */
export function hasQuotedMessageInstruction(
  body: string,
  quotes: readonly QuotedReferenceEntry[],
): boolean {
  if (body.trim().length > 0) return true;
  return quotes.some((entry) => Boolean(normalizeQuotedReference(entry).comment));
}

/**
 * 判断普通会话用户输入是否具备可发送内容：正文非空、至少一条引用含批注或包含至少一张图片附件。
 *
 * @param input - 用户正文、引用列表与图片附件数量。
 * @returns 满足任一有效输入条件时返回 true。
 */
export function hasSessionInputContent(input: {
  readonly body?: string;
  readonly quotes?: readonly QuotedReferenceEntry[];
  readonly attachmentCount?: number;
}): boolean {
  if ((input.attachmentCount ?? 0) > 0) return true;
  return hasQuotedMessageInstruction(input.body ?? "", input.quotes ?? []);
}

const quotedUserMessageBaseSchema = z
  .object({
    body: z.string().trim().max(1_000_000),
    quotes: z.array(quotedReferenceEntrySchema).min(1),
  })
  .strict();

export const quotedUserMessageSchema = quotedUserMessageBaseSchema;

/** Native Custom Entry associated with a persisted Pi user message, not model context. */
export const QUOTED_USER_ENTRY_TYPE = "custom.user.quote";
export const quotedUserEntryDataSchema = quotedUserMessageBaseSchema.extend({
  version: z.literal(1),
  targetEntryId: z.string().min(1),
});

/** 提取引用消息用于标题、时间线和 Trace 摘要的用户指令文本；总正文为空时回退至首条批注。 */
export function quotedMessageSummary(quoted: QuotedUserMessage): string {
  const body = quoted.body.trim();
  if (body) return body;
  for (const entry of quoted.quotes) {
    const comment = normalizeQuotedReference(entry).comment;
    if (comment) return comment;
  }
  return "";
}

const sessionMessageRequestFields = {
  message: z.string().trim().max(1_000_000),
  attachmentIds: z.array(compactUuidSchema).max(10).optional(),
  quotedMessage: quotedUserMessageSchema.optional(),
};

function validateSessionMessageRequest(
  value: {
    readonly imageRequest?: unknown;
    readonly message: string;
    readonly attachmentIds?: readonly string[] | undefined;
    readonly quotedMessage?: QuotedUserMessage | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  const attachmentCount = value.attachmentIds?.length ?? 0;
  if (value.imageRequest) {
    if (value.message.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["message"],
        message: "图片请求必须提供非空描述。",
      });
    }
    return;
  }
  if (value.message.length === 0 && attachmentCount === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["message"],
      message: "消息内容与图片附件不能同时为空。",
    });
  }
  if (
    value.quotedMessage &&
    !hasSessionInputContent({
      body: value.quotedMessage.body,
      quotes: value.quotedMessage.quotes,
      attachmentCount,
    })
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["quotedMessage"],
      message: "引用消息必须包含正文、至少一条批注或图片附件。",
    });
  }
}

export const promptSessionRequestSchema = z
  .object({
    imageRequest: imageRequestSchema.optional(),
    ...sessionMessageRequestFields,
  })
  .strict()
  .superRefine(validateSessionMessageRequest);

export const queueSessionMessageRequestSchema = z
  .object(sessionMessageRequestFields)
  .strict()
  .superRefine(validateSessionMessageRequest);

/** Replaces the active branch's latest user message and starts a new response branch. */
export const replaceSessionMessageRequestSchema = z
  .object({
    imageRequest: imageRequestSchema.optional(),
    entryId: z.string().min(1),
    message: z.string().trim().max(1_000_000),
    quotedMessage: quotedUserMessageSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.imageRequest) return;
    if (value.imageRequest.replacesUserEntryId !== value.entryId) {
      ctx.addIssue({
        code: "custom",
        path: ["imageRequest"],
        message: "图片替换请求必须关联目标用户 Entry。",
      });
    }
    if (value.message.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["message"],
        message: "图片请求必须提供非空描述。",
      });
    }
  });

export const compactSessionRequestSchema = z
  .object({ customInstructions: z.string().trim().min(1).max(100_000).optional() })
  .strict();

export const forkSessionRequestSchema = z
  .object({ entryId: z.string().min(1), position: z.enum(["before", "at"]).default("before") })
  .strict();

export const forkSessionResponseSchema = z
  .object({ session: sessionSchema, selectedText: z.string().optional() })
  .strict();

export const labelSessionEntryRequestSchema = z
  .object({ targetId: z.string().min(1), label: z.string().max(200).nullable() })
  .strict();

export const setSessionModelRequestSchema = z
  .object({ providerId: compactUuidSchema, modelId: z.string().min(1) })
  .strict();

export const setSessionThinkingLevelRequestSchema = z
  .object({ level: piThinkingLevelSchema })
  .strict();

export const respondSessionUiRequestSchema = sessionUiResponseSchema;

export type PiThinkingLevel = z.infer<typeof piThinkingLevelSchema>;
export type SessionModel = z.infer<typeof sessionModelSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;
export type CreateSessionResponse = z.infer<typeof createSessionResponseSchema>;
export type ListSessionsResponse = z.infer<typeof listSessionsResponseSchema>;
export type SessionSnapshot = z.infer<typeof sessionSnapshotSchema>;
export type SessionEntriesResponse = z.infer<typeof sessionEntriesResponseSchema>;
export type SessionTreeResponse = z.infer<typeof sessionTreeResponseSchema>;
export type UpdateSessionRequest = z.infer<typeof updateSessionRequestSchema>;
export type SetSessionNameRequest = z.infer<typeof setSessionNameRequestSchema>;
export type PromptSessionRequest = z.infer<typeof promptSessionRequestSchema>;
export type QuotedUserMessage = z.infer<typeof quotedUserMessageSchema>;
export type QuotedUserEntryData = z.infer<typeof quotedUserEntryDataSchema>;
export type QueueSessionMessageRequest = z.infer<typeof queueSessionMessageRequestSchema>;
export type ReplaceSessionMessageRequest = z.infer<typeof replaceSessionMessageRequestSchema>;
export type CompactSessionRequest = z.infer<typeof compactSessionRequestSchema>;
export type ForkSessionRequest = z.infer<typeof forkSessionRequestSchema>;
export type ForkSessionResponse = z.infer<typeof forkSessionResponseSchema>;
export type LabelSessionEntryRequest = z.infer<typeof labelSessionEntryRequestSchema>;
export type SetSessionModelRequest = z.infer<typeof setSessionModelRequestSchema>;
export type SetSessionThinkingLevelRequest = z.infer<typeof setSessionThinkingLevelRequestSchema>;
export type RespondSessionUiRequest = z.infer<typeof respondSessionUiRequestSchema>;
