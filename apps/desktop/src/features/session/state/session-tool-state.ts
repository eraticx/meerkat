import type { ToolProgress } from "@meerkat/protocol";
import type { SessionView } from "./session-store";
import type { SessionToolView } from "./session-entry-state";
import { toolViewKey } from "./session-tool-identity";

export type ToolExecutionEvent = ToolProgress;

/** 仅将有明确持久身份的进度应用到目标 Assistant，正式结果由 Entry 重建。 */
export function reduceToolExecution(
  view: SessionView,
  event: ToolExecutionEvent,
  sessionId: string,
  messageId: string,
  invocationId: string,
): SessionView {
  const key = toolViewKey(sessionId, messageId, event.toolCallId);
  const current = view.tools[key];
  if (current?.status === "completed") return view;
  const tool: SessionToolView = {
    ...current,
    key,
    messageId,
    invocationId,
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    ...(event.parentToolCallId
      ? {
          parentToolCallId: event.parentToolCallId,
          parentKey: toolViewKey(sessionId, messageId, event.parentToolCallId),
        }
      : {}),
    args: current?.args ?? {},
    ...(event.type === "tool_execution_start"
      ? { startedAt: current?.startedAt ?? performance.now() }
      : {}),
    ...(event.type === "tool_execution_update" && event.partialResult !== undefined
      ? { partialResult: event.partialResult }
      : {}),
    status: "running",
  };
  return { ...view, tools: { ...view.tools, [key]: tool } };
}
