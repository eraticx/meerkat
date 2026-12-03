import { z } from "zod";

import { runtimeCursorSchema, runtimeRecordIdSchema } from "./session-runtime.js";

/** 成功回复或等待作答的轻量通知；一份问卷对应一条提问事件，不包含模型正文。 */
export const sessionNotificationSchema = z
  .object({
    id: runtimeRecordIdSchema,
    type: z.enum(["run.completed", "question.requested"]),
    sessionId: z.string().min(1),
    sessionName: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .strict();
export type SessionNotification = z.infer<typeof sessionNotificationSchema>;

/** cursor 确认本页扫描水位；首次请求只建立基线，hasMore 时继续读取下一页。 */
export const sessionNotificationPageSchema = z
  .object({
    notifications: z.array(sessionNotificationSchema).max(100),
    cursor: runtimeCursorSchema,
    hasMore: z.boolean(),
  })
  .strict();
export type SessionNotificationPage = z.infer<typeof sessionNotificationPageSchema>;
