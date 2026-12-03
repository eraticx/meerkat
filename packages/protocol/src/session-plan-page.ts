import { z } from "zod";
import { sessionPlanSchema } from "./session-plans.js";
import { planExecutionDetailsSchema } from "./planning.js";
import { runtimeCursorSchema } from "./session-runtime.js";

/** Bounded plan metadata at one committed watermark and branch; a page may be empty while its cursor advances. */
export const sessionPlanPageSchema = z
  .object({
    sessionId: z.string().min(1),
    /** 记录水位；空会话为 "0"，不表示已提交记录。 */
    atRecordId: runtimeCursorSchema,
    leafId: z.string().nullable(),
    plans: z.array(sessionPlanSchema).max(64),
    planExecutions: z.array(planExecutionDetailsSchema).max(64),
    nextCursor: z.string().min(1).max(2048).nullable(),
  })
  .strict();
export type SessionPlanPage = z.infer<typeof sessionPlanPageSchema>;

/** One target version's branch-membership proof; false is conclusive only after nextCursor becomes null. */
export const sessionPlanExecutionPageSchema = z
  .object({
    sessionId: z.string().min(1),
    planId: sessionPlanSchema.shape.id,
    revision: sessionPlanSchema.shape.revision,
    /** 记录水位；空会话为 "0"，不表示已提交记录。 */
    atRecordId: runtimeCursorSchema,
    leafId: z.string().nullable(),
    accepted: z.boolean(),
    nextCursor: z.string().min(1).max(2048).nullable(),
  })
  .strict()
  .refine((value) => !value.accepted || value.nextCursor === null);
export type SessionPlanExecutionPage = z.infer<typeof sessionPlanExecutionPageSchema>;
