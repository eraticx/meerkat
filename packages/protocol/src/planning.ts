import { z } from "zod";
import { sessionPlanSchema } from "./session-plans.js";

/** 工作模式只控制规划流程，工具授权仍由 Session permissionMode 决定。 */
export const sessionModeSchema = z.enum(["normal", "plan"]);
export type SessionMode = z.infer<typeof sessionModeSchema>;

export const PLAN_MODE_ENTRY_TYPE = "custom.plan.mode";
/** 隐藏实施指令的持久化类型；正文固定为点击实施时校验通过的计划快照。 */
export const PLAN_EXECUTION_ENTRY_TYPE = "custom.plan.execute";

/** 实施指令的必需关联信息，用于模式恢复和版本校验。 */
export const planExecutionDetailsSchema = z
  .object({
    version: z.literal(1),
    planId: sessionPlanSchema.shape.id,
    revision: sessionPlanSchema.shape.revision,
  })
  .strict();
export type PlanExecutionDetails = z.infer<typeof planExecutionDetailsSchema>;

/** 模式记录用于恢复当前分支；version 仅标识持久化格式。 */
export const planModeEntryDataSchema = z
  .object({ version: z.literal(1), mode: sessionModeSchema })
  .strict();

export const setSessionModeRequestSchema = z.object({ mode: sessionModeSchema }).strict();
export type SetSessionModeRequest = z.infer<typeof setSessionModeRequestSchema>;
