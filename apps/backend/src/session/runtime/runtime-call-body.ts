import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  TOOL_INPUT_ENTRY_TYPE,
  TOOL_RESULT_ENTRY_TYPE,
  toolInputEntryDataSchema,
  toolResultEntryDataSchema,
  type RuntimeEventPayload,
  type ToolInvocationSummary,
} from "@meerkat/protocol";

import { inconsistent } from "./runtime-sql.js";

export type ToolBodyBinding = Extract<
  RuntimeEventPayload,
  { type: "tool.created" | "tool.input_committed" | "tool.result_committed" }
>;

/**
 * Checks one already located Pi body against its immutable invocation identity.
 * @throws When a native role, tool-call block or Custom Entry identity does not match.
 */
export function validateToolBody(
  invocation: ToolInvocationSummary,
  binding: ToolBodyBinding,
  entry: SessionEntry,
  declaredCalls?: ReadonlyMap<string, string>,
): void {
  if (
    invocation.messageId !== binding.data.messageId ||
    invocation.toolCallId !== binding.data.toolCallId ||
    entry.id !== binding.data.entryId
  )
    throw inconsistent("工具正文关联的消息级身份不一致。");
  const result = binding.type === "tool.result_committed";
  const original = binding.type === "tool.created" && invocation.parentInvocationId === null;
  if (original) {
    if (
      entry.id !== invocation.messageId ||
      entry.type !== "message" ||
      entry.message.role !== "assistant" ||
      (declaredCalls
        ? declaredCalls.get(invocation.toolCallId) !== invocation.toolName
        : !entry.message.content.some(
            (block) =>
              block.type === "toolCall" &&
              block.id === invocation.toolCallId &&
              block.name === invocation.toolName,
          ))
    )
      throw inconsistent("根调用输入不属于原始 Assistant。");
  } else if (result && invocation.parentInvocationId === null) {
    if (
      entry.type !== "message" ||
      entry.message.role !== "toolResult" ||
      entry.message.toolCallId !== invocation.toolCallId ||
      entry.message.toolName !== invocation.toolName
    )
      throw inconsistent("根调用结果身份不一致。");
  } else {
    const customType = result ? TOOL_RESULT_ENTRY_TYPE : TOOL_INPUT_ENTRY_TYPE;
    const data = (result ? toolResultEntryDataSchema : toolInputEntryDataSchema).safeParse(
      entry.type === "custom" ? entry.data : undefined,
    );
    if (
      entry.type !== "custom" ||
      entry.customType !== customType ||
      !data.success ||
      data.data.invocationId !== invocation.id ||
      data.data.sessionId !== invocation.sessionId ||
      data.data.runId !== invocation.runId ||
      data.data.messageId !== invocation.messageId ||
      data.data.toolCallId !== invocation.toolCallId
    )
      throw inconsistent("子调用或预处理正文身份不一致。");
  }
}
