import { z } from "zod";
import { runHandleSchema } from "./session-runtime.js";

/** 隐藏续写指令的持久化类型；内容由 Backend 固定生成。 */
export const CONTINUATION_ENTRY_TYPE = "custom.continuation";
/** 用户停止决定，只作为控制 Entry 保存，不参与模型上下文。 */
export const RESPONSE_STOP_ENTRY_TYPE = "custom.response.stop";

/** 关联 ID 由 Backend 从同一活动分支计算，客户端不得提供。 */
export const continuationDetailsSchema = z
  .object({
    version: z.literal(1),
    targetEntryId: z.string().min(1),
    rootEntryId: z.string().min(1),
    recoveryOfEntryId: z.string().min(1).optional(),
  })
  .strict();

/** 被用户停止的已接受操作内最新 Assistant 或尚未产出回复的标记。 */
export const responseStopDataSchema = z
  .object({
    version: z.literal(1),
    targetEntryId: z.string().min(1),
  })
  .strict();

/** 合成工具终结结果的事实；unknown 不能被当作操作成功。 */
export const toolRecoverySchema = z
  .object({
    version: z.literal(1),
    outcome: z.enum(["not_started", "unknown"]),
  })
  .strict();

/** 页首跨页回复组的稳定标识及证明其归属的标记。 */
export const leadingContinuationSchema = z
  .object({
    rootEntryId: z.string().min(1),
    markerEntryId: z.string().min(1),
  })
  .strict();

/** 以失败 Assistant 或未完成标记的 ID 作为并发令牌。 */
export const continueSessionRequestSchema = z.object({ entryId: z.string().min(1) }).strict();
/** 仅在标记追加成功后返回；运行结果通过 SSE 表达。 */
export const continueSessionResponseSchema = z
  .object({
    continuationEntryId: z.string().min(1),
    /** 同一问答的持久 Run 身份。 */
    run: runHandleSchema,
  })
  .strict();

export type ContinuationDetails = z.infer<typeof continuationDetailsSchema>;
export type LeadingContinuation = z.infer<typeof leadingContinuationSchema>;
export type ContinueSessionRequest = z.infer<typeof continueSessionRequestSchema>;
export type ContinueSessionResponse = z.infer<typeof continueSessionResponseSchema>;
