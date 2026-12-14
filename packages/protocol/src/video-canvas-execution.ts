import { z } from "zod";
import { compactUuidSchema } from "./uuid.js";
import {
  canvasActionSchema,
  canvasModelSnapshotSchema,
  canvasNodeTypeSchema,
} from "./video-canvas.js";
import { videoAssetSchema } from "./video-assets.js";

/** 调用未知优先于文件保存失败；结果码固定归类，不从消息猜测结论。 */
export const canvasExecutionResultCodeSchema = z.enum([
  "CALL_FAILED",
  "RESULT_DOWNLOAD_FAILED",
  "NO_RESULT",
  "OUTCOME_UNKNOWN",
  "RESULT_SAVE_FAILED",
  "INVALID_OUTPUT",
  "REFERENCE_MISMATCH",
  "CANCELLED",
  "NOT_SUBMITTED",
]);
export type CanvasExecutionResultCode = z.infer<typeof canvasExecutionResultCodeSchema>;
export const canvasExecutionStatusSchema = z.enum([
  "accepted",
  "submitting",
  "running",
  "completed",
  "failed",
  "unknown",
  "cancelled",
]);
/** 画布可读的视频进度，由 Backend 根据上游观察与本地下载阶段更新。 */
export const canvasVideoProgressSchema = z
  .object({
    status: z.enum(["queued", "running", "downloading"]),
    percent: z.number().min(0).max(100).nullable(),
  })
  .strict();
export type CanvasVideoProgress = z.infer<typeof canvasVideoProgressSchema>;

/** 执行快照保存调用时的端点标识，供历史展示和原连接比对。 */
export const canvasExecutionModelSnapshotSchema = canvasModelSnapshotSchema.extend({
  endpointType: z.string().min(1).max(200),
});
export type CanvasExecutionModelSnapshot = z.infer<typeof canvasExecutionModelSnapshotSchema>;

export const canvasExecutionMetadataSchema = z
  .object({
    model: canvasExecutionModelSnapshotSchema,
    phase: z.enum(["persisting-results", "results-settled"]).optional(),
    startedAt: z.number().int().nonnegative().optional(),
    videoProgress: canvasVideoProgressSchema.optional(),
  })
  .strict();

/** asset 与 available 是读取投影；结果表只保存 action 正文及处理状态。 */
export const canvasExecutionResultSchema = z
  .object({
    id: compactUuidSchema,
    executionId: compactUuidSchema,
    content: z.string().nullable(),
    status: z.enum(["pending", "available", "failed"]),
    createdAt: z.number().int().nonnegative(),
    finishedAt: z.number().int().nonnegative().nullable(),
    asset: videoAssetSchema.nullable(),
    available: z.boolean(),
  })
  .strict();
export type CanvasExecutionResult = z.infer<typeof canvasExecutionResultSchema>;

/** finishedAt 和 closedAt 分别表达明确结论与锁释放，未知执行不能隐式重发。 */
export const canvasExecutionSchema = z
  .object({
    executionId: compactUuidSchema,
    workflowId: compactUuidSchema,
    nodeId: compactUuidSchema,
    nodeType: canvasNodeTypeSchema,
    action: canvasActionSchema,
    status: canvasExecutionStatusSchema,
    resultCode: canvasExecutionResultCodeSchema.nullable(),
    message: z.string().max(300).nullable(),
    metadata: canvasExecutionMetadataSchema,
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    finishedAt: z.number().int().nonnegative().nullable(),
    closedAt: z.number().int().nonnegative().nullable(),
    results: z.array(canvasExecutionResultSchema),
  })
  .strict();
export type CanvasExecution = z.infer<typeof canvasExecutionSchema>;
export const canvasExecutionSummarySchema = canvasExecutionSchema.omit({ results: true });
export type CanvasExecutionSummary = z.infer<typeof canvasExecutionSummarySchema>;

/** 提交前必须持久化此身份；重发复用原 ID 与版本，不携带第二份生成参数。 */
export const submitCanvasExecutionRequestSchema = z
  .object({
    executionId: compactUuidSchema,
    workflowId: compactUuidSchema,
    nodeId: compactUuidSchema,
    action: canvasActionSchema,
    expectedRevision: z.number().int().positive(),
  })
  .strict();
export type SubmitCanvasExecutionRequest = z.infer<typeof submitCanvasExecutionRequestSchema>;
/** 媒体结果正文仅引用已经分配身份的本地素材。 */
export const canvasMediaResultContentSchema = z.object({ assetId: compactUuidSchema }).strict();
export const canvasImageResultContentSchema = canvasMediaResultContentSchema;
export const canvasExecutionPageSchema = z
  .object({ executions: z.array(canvasExecutionSchema), nextCursor: compactUuidSchema.nullable() })
  .strict();
export const canvasExecutionQuerySchema = z
  .object({
    nodeId: compactUuidSchema.optional(),
    action: canvasActionSchema.optional(),
    cursor: compactUuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
export type CanvasExecutionQuery = z.infer<typeof canvasExecutionQuerySchema>;
