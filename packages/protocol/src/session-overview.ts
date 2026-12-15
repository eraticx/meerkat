import { z } from "zod";
import { runtimeCursorSchema, runtimeRecordIdSchema } from "./session-runtime.js";
import { sessionNotificationPageSchema } from "./session-notifications.js";

/** 概览只传导航信息；归档包含所属项目归档，不携带正文或执行上下文。 */
export const sessionOverviewSchema = z
  .object({
    sessionId: z.string().min(1),
    name: z.string().min(1).nullable(),
    isActive: z.boolean(),
    archived: z.boolean(),
  })
  .strict();
export type SessionOverview = z.infer<typeof sessionOverviewSchema>;

export const OVERVIEW_BATCH_SIZE = 100;

/** 每次连接从第 0 批开始；通知基线独立于详情流游标，只有通知页确认后续水位。 */
export const sessionOverviewFrameSchema = z.discriminatedUnion("event", [
  z
    .object({
      event: z.literal("overview.snapshot"),
      data: z
        .object({
          index: z.number().int().nonnegative(),
          done: z.boolean(),
          notificationCursor: runtimeCursorSchema,
          sessions: z.array(sessionOverviewSchema).max(OVERVIEW_BATCH_SIZE),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      event: z.literal("overview.changed"),
      data: sessionOverviewSchema.extend({
        /** 新运行、历史替换或非成功终态使较早的预取失效；普通忙闲/名称变化不推进该值。 */
        invalidatedAt: runtimeRecordIdSchema.optional(),
      }),
    })
    .strict(),
  z
    .object({
      event: z.literal("overview.removed"),
      data: z.object({ sessionId: z.string().min(1) }).strict(),
    })
    .strict(),
  z
    .object({ event: z.literal("notifications.page"), data: sessionNotificationPageSchema })
    .strict(),
]);
export type SessionOverviewFrame = z.infer<typeof sessionOverviewFrameSchema>;
