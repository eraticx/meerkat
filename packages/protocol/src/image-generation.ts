import { z } from "zod";
import { compactUuidSchema } from "./uuid.js";
import { imageMediaTypeSchema } from "./attachments.js";
import { piUsageSchema } from "./pi-wire-messages.js";
import { imageCapabilitiesSchema, imageOperationSchema } from "./image-capabilities.js";
import {
  runHandleSchema,
  sessionEntryReferenceSchema,
  toolEntryIdentitySchema,
} from "./session-runtime.js";
import { imageInvocationReferenceSchema } from "./image-invocation-reference.js";
import {
  imageAspectRatioSchema,
  imageResolutionSchema,
  imageExecutionSnapshotSchema,
} from "./image-output.js";

export const IMAGE_REQUEST_INTENT = "custom.image.request.intent";
export const IMAGE_REQUEST_END = "custom.image.request.end";
export const IMAGE_REQUEST_ABANDONED = "custom.image.request.abandoned";
export const IMAGE_REQUEST_RECEPTION = "custom.image.request.reception";
export const IMAGE_GENERATION_TOOL = "generate_images";

/** v1 图片请求冻结数量及提交身份，明确三种操作与可选编辑约束。 */
const imageRequestBaseSchema = z
  .object({
    requestId: compactUuidSchema,
    providerId: compactUuidSchema,
    modelId: z.string().min(1),
    count: z.number().int().min(1).max(4),
    aspectRatio: imageAspectRatioSchema.optional(),
    resolution: imageResolutionSchema.optional(),
    quality: z.string().min(1).max(50).optional(),
    stylePreset: z
      .enum(["cyberpunk", "cinematic", "anime", "3d", "photographic", "retro"])
      .optional(),
    sourceAttachmentId: compactUuidSchema.optional(),
    originalRequestId: compactUuidSchema.optional(),
    retryItemIndices: z.array(z.number().int().nonnegative()).min(1).max(4).optional(),
    replacesUserEntryId: z.string().min(1).optional(),
  })
  .strict();

const currentImageRequestSchema = imageRequestBaseSchema.extend({
  version: z.literal(1),
  operation: imageOperationSchema,
  /** 从明确的修改入口进入时，禁止 Agent 改变编辑意图；接口由服务商适配决定。 */
  operationConstraint: z.literal("image-edit").optional(),
});
export type CurrentImageRequest = z.infer<typeof currentImageRequestSchema>;

/** 仅接受当前 v1 请求；操作、来源及重试关联不一致时拒绝解析。 */
export const imageRequestSchema = currentImageRequestSchema.superRefine((request, context) => {
  const needsSource = request.operation !== "text-to-image";
  if (needsSource !== Boolean(request.sourceAttachmentId))
    context.addIssue({
      code: "custom",
      message: "图生图和图片编辑必须提供来源，文生图不能提供来源。",
    });
  if (request.operationConstraint && request.operation !== request.operationConstraint)
    context.addIssue({ code: "custom", message: "明确的图片编辑不能切换为其他操作。" });
  if (
    request.retryItemIndices &&
    (!request.originalRequestId ||
      new Set(request.retryItemIndices).size !== request.retryItemIndices.length)
  )
    context.addIssue({ code: "custom", message: "重试项必须唯一并关联原请求。" });
});
export type ImageRequest = z.infer<typeof imageRequestSchema>;

/** Canonical references point to Pi generation bytes; model previews may have different bytes. */
export const generatedImageSchema = z
  .object({
    canonical: z
      .object({
        type: z.literal("attachment"),
        attachmentId: compactUuidSchema,
        mediaType: imageMediaTypeSchema,
      })
      .strict(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    modelVisible: z
      .object({
        type: z.literal("attachment"),
        attachmentId: compactUuidSchema,
        mediaType: imageMediaTypeSchema,
      })
      .strict()
      .optional(),
  })
  .strict();
/** 可选的失败诊断；原始原因先脱敏，HTTP 状态对应失败阶段，历史结果可缺省。 */
export const imageFailureSchema = z
  .object({
    stage: z.enum(["request", "response", "download", "validation", "storage"]),
    code: z.enum([
      "INVALID_REQUEST",
      "HTTP_ERROR",
      "OUTPUT_SIZE_REJECTED",
      "TIMEOUT",
      "ABORTED",
      "NETWORK_ERROR",
      "INVALID_RESPONSE",
      "INVALID_IMAGE",
      "RESPONSE_TOO_LARGE",
      "EMPTY_RESPONSE",
      "REQUEST_FAILED",
      "VALIDATION_FAILED",
      "STORAGE_FAILED",
    ]),
    httpStatus: z.number().int().min(100).max(599).optional(),
    /** 底层异常或服务返回的原始原因，经脱敏后供界面与模型解释失败。 */
    message: z.string().min(1).max(300).optional(),
  })
  .strict();
export type ImageFailure = z.infer<typeof imageFailureSchema>;

export const imageItemSchema = z
  .object({
    itemIndex: z.number().int().nonnegative(),
    state: z.enum(["pending", "started", "succeeded", "failed", "unknown", "not_started"]),
    reasonCode: z
      .enum([
        "NO_IMAGE",
        "UPSTREAM_REJECTED",
        "DOWNLOAD_FAILED",
        "OUTCOME_UNKNOWN",
        "INVALID_IMAGE",
        "SAVE_FAILED",
        "STOPPED",
        "NOT_STARTED",
        "FILE_UNAVAILABLE",
      ])
      .nullable(),
    images: z.array(generatedImageSchema),
    responseId: z.string().optional(),
    usage: piUsageSchema.optional(),
    elapsedMs: z.number().nonnegative().optional(),
    failure: imageFailureSchema.optional(),
  })
  .strict();
export type ImageItem = z.infer<typeof imageItemSchema>;
export const imageResultSchema = z
  .object({
    type: z.literal("meerkat.image-result.v1"),
    originSessionId: z.string().min(1),
    request: imageRequestSchema,
    executionSnapshot: imageExecutionSnapshotSchema.optional(),
    prompt: z.string().min(1),
    outcome: z.enum(["succeeded", "partial", "failed", "unknown", "not_started", "stopped"]),
    items: z.array(imageItemSchema),
    stopped: z.boolean(),
  })
  .strict();
export type ImageResult = z.infer<typeof imageResultSchema>;

/** 原生 Custom Entry 中的请求控制事实；分叉继承的记录不授予新会话执行权限。 */
export const imageReceptionSchema = z
  .object({
    version: z.literal(1),
    sessionId: z.string().min(1),
    requestId: compactUuidSchema,
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    attemptId: compactUuidSchema,
    acceptance: z.enum(["receiving", "accepted", "not_accepted", "inconsistent"]),
    intentEntryId: z.string().min(1).nullable(),
    userEntryId: z.string().min(1).nullable(),
    toolCallId: z.string().min(1).nullable(),
    /** 工具消费后关联不可变调用身份；消费前省略。 */
    toolInvocationId: z.string().min(1).optional(),
    stopped: z.boolean(),
  })
  .strict();
export type ImageReception = z.infer<typeof imageReceptionSchema>;

export const imageIntentSchema = z
  .object({
    version: z.literal(1),
    originSessionId: z.string().min(1),
    attemptId: compactUuidSchema,
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    userFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    request: imageRequestSchema,
  })
  .strict();
export const imageEndSchema = z
  .object({
    version: z.literal(1),
    originSessionId: z.string().min(1),
    requestId: compactUuidSchema,
    userEntryId: z.string().min(1),
    reasonCode: z.enum([
      "NO_TOOL_CALL",
      "BACKEND_RESTARTED",
      "MODEL_FAILED_BEFORE_TOOL",
      "TOOL_NOT_EXECUTED",
      "STOPPED",
    ]),
  })
  .strict();

/** 未被用户消息接受的 intent；显式携带请求身份，供统一存储投影定位。 */
export const imageAbandonedSchema = z
  .object({ requestId: compactUuidSchema, intentEntryId: z.string().min(1) })
  .strict();

/** Counts plan calls separately from the number of images actually saved by the provider. */
export const imageRequestSummarySchema = z
  .object({
    plannedItemCount: z.number().int().min(0).max(4),
    actualImageCount: z.number().int().nonnegative(),
    itemCounts: z
      .object({
        pending: z.number().int().nonnegative(),
        started: z.number().int().nonnegative(),
        succeeded: z.number().int().nonnegative(),
        failed: z.number().int().nonnegative(),
        unknown: z.number().int().nonnegative(),
        not_started: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();

/** Deferred final result; the exact immutable Entry must be checked against the request and tool-call identity. */
const messageResultReference = z
  .object({
    entry: sessionEntryReferenceSchema,
    format: z.literal("image-batch-v1"),
    toolName: z.literal(IMAGE_GENERATION_TOOL),
  })
  .strict();
/** Nested batches keep their canonical Custom identity even when the Entry is inherited by a fork. */
export const imageResultReferenceSchema = z.discriminatedUnion("format", [
  messageResultReference,
  z
    .object({
      entry: sessionEntryReferenceSchema,
      format: z.literal("image-custom-batch-v1"),
      toolName: z.literal(IMAGE_GENERATION_TOOL),
      identity: toolEntryIdentitySchema.strict(),
    })
    .strict(),
]);
export type ImageResultReference = z.infer<typeof imageResultReferenceSchema>;

/** 请求与真实工具执行的投影；没有工具调用的默认设置仅用于接收状态，不显示生成结果。 */
export const imageRequestStateSchema = z
  .object({
    requestId: compactUuidSchema,
    originSessionId: z.string().min(1),
    acceptance: z.enum(["receiving", "accepted", "not_accepted", "inconsistent"]),
    phase: z.enum([
      "receiving",
      "accepted",
      "not_accepted",
      "inconsistent",
      "running",
      "succeeded",
      "partial",
      "failed",
      "unknown",
      "not_started",
      "not_generated",
      "interrupted",
      "stopped",
    ]),
    reasonCode: z
      .enum([
        "IMAGE_REQUEST_INCONSISTENT",
        "FORK_INHERITED",
        "NO_TOOL_CALL",
        "BACKEND_RESTARTED",
        "MODEL_FAILED_BEFORE_TOOL",
        "TOOL_NOT_EXECUTED",
        "STOPPED",
      ])
      .nullable(),
    intentEntryId: z.string().nullable(),
    userEntryId: z.string().nullable(),
    /** 实际图片工具调用标识；尚未调用时为 null。 */
    toolCallId: z.string().nullable(),
    /** Original Custom call namespace pins nested cards to their root Assistant, also outside the loaded body window. */
    toolIdentity: toolEntryIdentitySchema.strict().optional(),
    toolResultEntryId: z.string().nullable(),
    onCurrentBranch: z.boolean(),
    request: imageRequestSchema.nullable(),
    result: imageResultSchema.nullable(),
    /** When present, result/items are not loaded; summary and phase remain committed facts, availability is deferred. */
    resultReference: imageResultReferenceSchema.optional(),
    /** Running input/child bodies can be deferred independently of the final result. */
    invocationReference: imageInvocationReferenceSchema.optional(),
    items: z.array(imageItemSchema),
    summary: imageRequestSummarySchema,
    unavailableAttachmentIds: z.array(compactUuidSchema),
  })
  .strict()
  .superRefine((state, context) => {
    if (
      state.resultReference &&
      (state.result !== null ||
        state.items.length !== 0 ||
        state.request === null ||
        state.toolCallId === null ||
        state.toolResultEntryId !== state.resultReference.entry.id)
    )
      context.addIssue({ code: "custom", message: "图片结果引用与请求正文身份不一致。" });
    const invocation = state.invocationReference;
    const final = state.resultReference;
    const identity = state.toolIdentity;
    if (
      identity &&
      (identity.sessionId !== state.originSessionId ||
        identity.runId !== state.userEntryId ||
        identity.toolCallId !== state.toolCallId ||
        (invocation &&
          (identity.invocationId !== invocation.parent.id ||
            identity.messageId !== invocation.parent.messageId)) ||
        (final?.format === "image-custom-batch-v1" &&
          (identity.invocationId !== final.identity.invocationId ||
            identity.messageId !== final.identity.messageId)))
    )
      context.addIssue({ code: "custom", message: "嵌套图片展示与原始调用身份不一致。" });
    if (
      final?.format === "image-custom-batch-v1" &&
      (final.identity.sessionId !== state.originSessionId ||
        final.identity.runId !== state.userEntryId ||
        final.identity.toolCallId !== state.toolCallId)
    )
      context.addIssue({ code: "custom", message: "嵌套图片结果引用与原始问答身份不一致。" });
    if (
      invocation &&
      (state.resultReference ||
        state.result !== null ||
        state.request === null ||
        state.phase !== "running" ||
        state.acceptance !== "accepted" ||
        state.toolResultEntryId !== null ||
        state.toolCallId !== invocation.parent.toolCallId ||
        state.userEntryId !== invocation.parent.runId ||
        state.originSessionId !== invocation.parent.sessionId ||
        invocation.children.length > state.summary.plannedItemCount ||
        state.items.length !== state.summary.plannedItemCount ||
        state.items.some((item, index) => item.itemIndex !== index))
    )
      context.addIssue({ code: "custom", message: "运行中的图片引用与请求身份或项顺序不一致。" });
  });
export type ImageRequestState = z.infer<typeof imageRequestStateSchema>;
export const imageRequestResponseSchema = z.object({ request: imageRequestStateSchema }).strict();
export const imageAcceptanceSchema = z
  .object({
    requestId: compactUuidSchema,
    userEntryId: z.string().min(1),
    intentEntryId: z.string().min(1),
    /** 同一接收事务提交的 Run 身份。 */
    run: runHandleSchema,
  })
  .strict();
export type ImageAcceptance = z.infer<typeof imageAcceptanceSchema>;

/** Enabled configured image models for a provider's generation protocol; secrets stay in Backend. */
export const imageModelSchema = z
  .object({
    providerId: compactUuidSchema,
    providerName: z.string(),
    modelId: z.string(),
    name: z.string(),
    imageCapabilities: imageCapabilitiesSchema,
    /** 应用可提交的比例选项；是否被上游接受由服务商说明和实际反馈决定。 */
    aspectRatios: z.array(imageAspectRatioSchema),
    resolutions: z.array(imageResolutionSchema),
    qualities: z.array(z.string()),
    maxCount: z.number().int().min(1).max(4),
    maxInputBytes: z.number().positive(),
    maxOutputBytes: z.number().positive(),
  })
  .strict();
export type ImageModelCapability = z.infer<typeof imageModelSchema>;
export const imageModelsResponseSchema = z.object({ models: z.array(imageModelSchema) }).strict();
