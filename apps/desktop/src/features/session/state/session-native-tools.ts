import {
  TOOL_INPUT_ENTRY_TYPE,
  TOOL_RESULT_ENTRY_TYPE,
  toolEntryIdentitySchema,
  type PiSessionEntry,
  type ToolInvocationSummary,
} from "@meerkat/protocol";
import type { SessionToolView } from "./session-entry-state";
import { toolViewKey } from "./session-tool-identity";

/** Adds selected native child/preprocessed bodies using exact control identities; inherited bodies cannot acquire new calls. */
export function appendNativeToolViews(
  branch: readonly PiSessionEntry[],
  tools: Record<string, SessionToolView>,
  invocations: Readonly<Record<string, ToolInvocationSummary>>,
  observed?: Readonly<Record<string, SessionToolView>>,
): void {
  const inputs = new Map<string, unknown>();
  const results = new Map<string, unknown>();
  const visibleMessages = new Set(
    branch
      .filter((entry) => entry.type === "message" && entry.message.role === "assistant")
      .map((entry) => entry.id),
  );
  for (const entry of branch) {
    if (
      entry.type !== "custom" ||
      ![TOOL_INPUT_ENTRY_TYPE, TOOL_RESULT_ENTRY_TYPE].includes(entry.customType)
    )
      continue;
    const parsed = toolEntryIdentitySchema.safeParse(entry.data);
    if (!parsed.success) continue;
    const identity = parsed.data;
    const call = invocations[identity.invocationId];
    if (
      !call ||
      call.sessionId !== identity.sessionId ||
      call.runId !== identity.runId ||
      call.messageId !== identity.messageId ||
      call.toolCallId !== identity.toolCallId
    )
      continue;
    const data = entry.data as Record<string, unknown>;
    if (entry.customType === TOOL_INPUT_ENTRY_TYPE) inputs.set(call.id, data["input"]);
    else results.set(call.id, data["result"]);
  }
  for (const call of Object.values(invocations)) {
    if (!visibleMessages.has(call.messageId) && !inputs.has(call.id) && !results.has(call.id))
      continue;
    const key = toolViewKey(call.sessionId, call.messageId, call.toolCallId);
    const current = tools[key];
    const live = observed?.[key];
    const result = results.get(call.id);
    const status =
      call.finishedAt !== null || current?.result !== undefined
        ? "completed"
        : live?.status === "running" || call.status === "running"
          ? "running"
          : "pending";
    const parent = call.parentInvocationId ? invocations[call.parentInvocationId] : undefined;
    tools[key] = {
      ...current,
      key,
      invocationId: call.id,
      messageId: call.messageId,
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      ...(parent
        ? {
            parentToolCallId: parent.toolCallId,
            parentKey: toolViewKey(parent.sessionId, parent.messageId, parent.toolCallId),
          }
        : {}),
      args: inputs.has(call.id) ? inputs.get(call.id) : (current?.args ?? live?.args ?? {}),
      ...(live?.startedAt === undefined ? {} : { startedAt: live.startedAt }),
      ...(status === "running" && live?.partialResult !== undefined
        ? { partialResult: live.partialResult }
        : {}),
      status,
      ...(result &&
      typeof result === "object" &&
      "isError" in result &&
      typeof result.isError === "boolean"
        ? {
            result,
            isError: result.isError,
            ...("durationMs" in result && typeof result.durationMs === "number"
              ? { durationMs: result.durationMs }
              : {}),
          }
        : {}),
    };
  }
}

/** Updates already resolved controls without traversing native history again for every status event. */
export function updateNativeToolControls(
  tools: Readonly<Record<string, SessionToolView>>,
  calls: readonly ToolInvocationSummary[],
  invocations: Readonly<Record<string, ToolInvocationSummary>>,
): Record<string, SessionToolView> {
  const updated = { ...tools };
  for (const call of calls) {
    const key = toolViewKey(call.sessionId, call.messageId, call.toolCallId);
    const tool = updated[key];
    if (
      !tool ||
      tool.messageId !== call.messageId ||
      (tool.invocationId && tool.invocationId !== call.id)
    )
      continue;
    const parent = call.parentInvocationId ? invocations[call.parentInvocationId] : undefined;
    updated[key] = {
      ...tool,
      invocationId: call.id,
      ...(parent
        ? {
            parentToolCallId: parent.toolCallId,
            parentKey: toolViewKey(parent.sessionId, parent.messageId, parent.toolCallId),
          }
        : {}),
      status:
        call.finishedAt !== null || tool.result !== undefined
          ? "completed"
          : call.status === "running" || tool.status === "running"
            ? "running"
            : "pending",
    };
  }
  return updated;
}
