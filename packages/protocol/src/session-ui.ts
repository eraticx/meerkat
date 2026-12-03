import { z } from "zod";

import { piExtensionUiRequestSchema } from "./pi-wire-ui.js";

const identifier = z.string().trim().min(1).max(100);
const answerText = z.string().trim().min(1).max(10000);
const optionSchema = z
  .object({
    id: identifier,
    label: z.string().trim().min(1).max(200),
    description: z.string().trim().max(1000).optional(),
    recommended: z.boolean().optional(),
  })
  .strict();

/** 单选候选项与纯文本题；“其他”由客户端提供，不占候选项名额。 */
export const sessionQuestionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      id: identifier,
      question: z.string().trim().min(1).max(2000),
      kind: z.literal("single_select"),
      options: z
        .array(optionSchema)
        .min(2)
        .max(6)
        .refine(
          (options) => new Set(options.map(({ id }) => id)).size === options.length,
          "选项 ID 不能重复。",
        )
        .refine(
          (options) => options.filter(({ recommended }) => recommended).length <= 1,
          "每题至多一个推荐项。",
        ),
    })
    .strict(),
  z
    .object({
      id: identifier,
      question: z.string().trim().min(1).max(2000),
      kind: z.literal("text"),
      placeholder: z.string().trim().max(1000).optional(),
    })
    .strict(),
]);

/** 每轮集中收集少量相关问题，问题 ID 在本轮内唯一。 */
export const sessionQuestionsSchema = z
  .array(sessionQuestionSchema)
  .min(1)
  .max(5)
  .refine(
    (questions) => new Set(questions.map(({ id }) => id)).size === questions.length,
    "问题 ID 不能重复。",
  );

/** 提问工具的模型输入，不包含由后端分配的请求和工具调用标识。 */
export const requestUserInputSchema = z.object({ questions: sessionQuestionsSchema }).strict();

/** 应用自有交互，不扩展 Pi 的原生 wire 请求集合。 */
export const sessionQuestionnaireRequestSchema = z
  .object({
    type: z.literal("session_questionnaire_request"),
    method: z.literal("questionnaire"),
    id: z.string().min(1),
    toolCallId: z.string().min(1),
    questions: sessionQuestionsSchema,
  })
  .strict();

/** 已回答题只携带选项 ID 或非空文本；跳过不携带隐式答案。 */
export const sessionQuestionAnswerSchema = z.union([
  z.object({ questionId: identifier, status: z.literal("skipped") }).strict(),
  z
    .object({ questionId: identifier, status: z.literal("answered"), optionId: identifier })
    .strict(),
  z.object({ questionId: identifier, status: z.literal("answered"), text: answerText }).strict(),
]);

export const sessionQuestionnaireResponseSchema = z
  .object({
    kind: z.literal("questionnaire"),
    answers: z
      .array(sessionQuestionAnswerSchema)
      .min(1)
      .max(5)
      .refine(
        (answers) => new Set(answers.map(({ questionId }) => questionId)).size === answers.length,
        "每题只能回答一次。",
      ),
  })
  .strict();

/** A durable tool approval is distinct from an ordinary extension confirmation dialog. */
export const sessionToolApprovalRequestSchema = z
  .object({
    type: z.literal("session_tool_approval_request"),
    method: z.literal("confirm"),
    id: z.string().min(1),
    toolInvocationId: z.string().min(1),
    title: z.string(),
    message: z.string(),
  })
  .strict();

/** Session 产品层同时承载原生扩展 UI 与结构化问答。 */
export const sessionUiRequestSchema = z.union([
  piExtensionUiRequestSchema,
  sessionQuestionnaireRequestSchema,
  sessionToolApprovalRequestSchema,
]);

/** HTTP 回答负载；整轮取消与单题跳过具有不同语义。 */
export const sessionUiResponseSchema = z.union([
  z.object({ value: z.string() }).strict(),
  z.object({ confirmed: z.boolean() }).strict(),
  z.object({ cancelled: z.literal(true) }).strict(),
  sessionQuestionnaireResponseSchema,
]);

export type SessionQuestion = z.infer<typeof sessionQuestionSchema>;
export type SessionQuestionAnswer = z.infer<typeof sessionQuestionAnswerSchema>;
export type SessionQuestionnaireRequest = z.infer<typeof sessionQuestionnaireRequestSchema>;
export type SessionToolApprovalRequest = z.infer<typeof sessionToolApprovalRequestSchema>;
export type SessionQuestionnaireResponse = z.infer<typeof sessionQuestionnaireResponseSchema>;
export type SessionUiRequest = z.infer<typeof sessionUiRequestSchema>;
export type SessionUiResponse = z.infer<typeof sessionUiResponseSchema>;

/** 问答完成的持久化工具结果；取消时 answers 为空，草稿不视为已提交。 */
export interface SessionQuestionnaireResult {
  readonly status: "completed" | "cancelled";
  readonly questions: readonly SessionQuestion[];
  readonly answers: readonly SessionQuestionAnswer[];
}
