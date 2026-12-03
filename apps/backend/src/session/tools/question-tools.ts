import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { requestUserInputSchema, type SessionQuestionnaireResult } from "@meerkat/protocol";
import { createRegisteredTool, textToolResult } from "@meerkat/tool-execution";
import type { SessionUiBridge } from "../host/ui-bridge.js";
import type { SessionToolLifecycle } from "./tool-lifecycle.js";

/**
 * 创建当前 Session 的提问工具，两种工作模式均无需文件或外部工具权限。
 * @param ui - 当前 Host 所有的交互队列。
 * @param tools - 在展示问题及确认回答前保存调用状态与 question 事件。
 * @returns 串行等待用户回答的工具，停止时由工具信号解除等待。
 */
export function createQuestionTool(ui: SessionUiBridge, tools: SessionToolLifecycle) {
  return createRegisteredTool({
    name: "request_user_input",
    label: "向用户提问",
    description:
      "在缺失信息会影响方案、结果或风险时，向用户询问 1～5 个问题并等待回答。互不依赖的问题可以同轮提出；如果一题的答案会影响另一题是否需要提问、题目内容或候选选项，则本轮只问一个关键前置问题，等待有效回答后再决定是否追问及其内容。同一主题不代表答案依赖；不要在同一次模型响应或工具脚本中预先排队依赖题，也不要把多个决策拼成一道复合题。每题使用唯一 id；kind 为 single_select（2～6 个选项，每项含唯一 id、label，可选 description、recommended，至多一个推荐项）或 text（可选 placeholder）。问题正文最多 2000 字符。单选自动支持其他文本回答，推荐选项要有依据。不要询问可从上下文或工具确认的事实，不重复询问已有答案或授权。跳过和取消不表示同意或授权，不自动选择推荐项，不得推断缺失答案或进入依赖该答案的分支。取消后不重复索要同一轮回答；跳过或取消后可继续不依赖所缺答案的工作，关键条件仍缺失时说明阻塞。",
    inputSchema: z.toJSONSchema(requestUserInputSchema),
    requiresApproval: false,
    executionMode: "sequential",
    execute: async (input, context) => {
      context.abortSignal?.throwIfAborted();
      const { questions } = requestUserInputSchema.parse(input);
      const requestId = randomUUID();
      tools.questionStarted(context.toolCallId, requestId);
      const result = await ui.askQuestions(
        {
          type: "session_questionnaire_request",
          method: "questionnaire",
          id: requestId,
          toolCallId: context.toolCallId,
          questions,
        },
        context.abortSignal,
        AsyncLocalStorage.bind((cancelled) =>
          tools.questionFinished(context.toolCallId, requestId, cancelled),
        ),
      );
      return textToolResult(formatQuestionResult(result), result);
    },
  });
}

/** 将问题与回答写入模型可见历史，取消与跳过始终明确标记。 */
function formatQuestionResult(result: SessionQuestionnaireResult): string {
  const lines = [
    result.status === "cancelled"
      ? "用户已取消本轮问答，未提交任何答案。不要重复索要同一轮回答；仅继续不依赖这些答案的工作，关键条件仍缺失时说明阻塞。"
      : "本轮问答已结束。",
  ];
  for (const question of result.questions) {
    lines.push(`\n问题：${question.question}`);
    const answer = result.answers.find(({ questionId }) => questionId === question.id);
    if (!answer) lines.push("状态：cancelled（未提交）");
    else if (answer.status === "skipped") lines.push("状态：skipped（用户跳过，不代表同意）");
    else {
      const selected =
        "optionId" in answer && question.kind === "single_select"
          ? question.options.find(({ id }) => id === answer.optionId)
          : undefined;
      lines.push(
        `状态：answered\n回答：${"text" in answer ? answer.text : (selected?.label ?? answer.optionId)}`,
      );
      if (selected?.description) lines.push(`选项说明：${selected.description}`);
    }
  }
  return lines.join("\n");
}
