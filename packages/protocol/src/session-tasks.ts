import { z } from "zod";

import { compactUuidSchema } from "./uuid.js";

export const TASK_GROUP_STATE_ENTRY_TYPE = "custom.task_group.state";
export const taskGroupStatusSchema = z.enum(["active", "paused", "completed", "cancelled"]);
export type TaskGroupStatus = z.infer<typeof taskGroupStatusSchema>;

/** 组内步骤的持久状态；暂停任务组时保留原步骤的中断位置。 */
export const sessionTodoSchema = z
  .object({
    content: z
      .string()
      .min(1)
      .refine((value) => Array.from(value).length <= 150),
    status: z.enum(["pending", "in_progress", "completed", "cancelled"]),
    priority: z.enum(["high", "medium", "low"]),
  })
  .strict();
export type SessionTodo = z.infer<typeof sessionTodoSchema>;

/** 任务业务身份使用 groupId；数据库自增主键不进入工具、接口或历史记录。 */
export const sessionTaskGroupSchema = z
  .object({
    groupId: compactUuidSchema,
    sessionId: z.string().min(1),
    title: z.string().trim().min(1).max(150),
    status: taskGroupStatusSchema,
    todos: z.array(sessionTodoSchema).min(1),
    lastRunId: z.string().min(1).nullable(),
    revision: z.number().int().positive().safe(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();
export type SessionTaskGroup = z.infer<typeof sessionTaskGroupSchema>;

export const sessionTaskGroupSummarySchema = sessionTaskGroupSchema.omit({ todos: true });
export type SessionTaskGroupSummary = z.infer<typeof sessionTaskGroupSummarySchema>;
export const sessionTaskGroupResponseSchema = z
  .object({ taskGroup: sessionTaskGroupSchema })
  .strict();

/** 游标限定会话、分支和任务变更水位，状态变化后需重新读取第一页。 */
export const sessionTaskGroupPageSchema = z
  .object({
    sessionId: z.string().min(1),
    leafId: z.string().nullable(),
    taskGroups: z.array(sessionTaskGroupSummarySchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export type SessionTaskGroupPage = z.infer<typeof sessionTaskGroupPageSchema>;

/** 新建传空身份和版本且标题必填；更新必须携带读取到的版本，标题传 null 沿用已有值。 */
export const writeTaskGroupRequestSchema = z
  .object({
    groupId: compactUuidSchema.nullable(),
    expectedRevision: z.number().int().positive().safe().nullable(),
    title: sessionTaskGroupSchema.shape.title.nullable(),
    status: taskGroupStatusSchema,
    todos: z
      .array(
        sessionTodoSchema.extend({
          content: z
            .string()
            .trim()
            .min(1)
            .transform((value) => Array.from(value).slice(0, 150).join("")),
        }),
      )
      .min(1),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.groupId === null) !== (value.expectedRevision === null))
      context.addIssue({
        code: "custom",
        message: "新建时 groupId 和 expectedRevision 均为空，更新时均须提供。",
      });
    if (value.groupId === null && value.title === null)
      context.addIssue({ code: "custom", message: "创建任务组时 title 必填。" });
    if (new Set(value.todos.map((todo) => todo.content)).size !== value.todos.length)
      context.addIssue({ code: "custom", message: "步骤描述不能重复。" });
    if (value.todos.filter((todo) => todo.status === "in_progress").length > 1)
      context.addIssue({ code: "custom", message: "只能有一条 in_progress 步骤。" });
    if (
      value.status === "completed" &&
      value.todos.some((todo) => todo.status === "pending" || todo.status === "in_progress")
    )
      context.addIssue({ code: "custom", message: "未结束的步骤不能归入已完成任务组。" });
  });
export type WriteTaskGroupRequest = z.infer<typeof writeTaskGroupRequestSchema>;

export const readTaskGroupRequestSchema = z
  .object({
    groupId: compactUuidSchema.nullable(),
    cursor: z.string().min(1).max(2048).nullable(),
  })
  .strict()
  .refine(
    (value) => value.groupId === null || value.cursor === null,
    "读取指定任务组时不传分页游标。",
  );

/** 隐藏的新版完整状态事实；历史分叉只重放此类型，不读取旧工具 details。 */
export const taskGroupStateEntrySchema = z
  .object({
    version: z.literal(1),
    reason: z.enum(["write", "switched", "stopped", "failed", "restarted", "forked"]),
    group: sessionTaskGroupSchema.omit({ sessionId: true }),
  })
  .strict();
export type TaskGroupStateEntry = z.infer<typeof taskGroupStateEntrySchema>;
