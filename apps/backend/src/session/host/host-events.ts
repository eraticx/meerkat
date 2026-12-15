import type { AgentSessionEvent, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  IMAGE_GENERATION_TOOL,
  PLAN_EXECUTION_ENTRY_TYPE,
  PLAN_MODE_ENTRY_TYPE,
  type PiExtensionError,
} from "@meerkat/protocol";
import type { HostOperation } from "./host-operation.js";
import type { SessionStreamHub } from "../stream/stream-hub.js";
import type { UserEntryBindings } from "./user-entry-bindings.js";
import type { SessionRunLifecycle } from "../execution/run-lifecycle.js";
import { eventFailureStage } from "../execution/run-failure.js";

interface HostEventOptions {
  onBusyChange: () => void;
  isInvalid: () => boolean;
  operation: HostOperation;
  stream: SessionStreamHub;
  reconcile: () => void;
  approvedToolCalls: Set<string>;
  userEntryBindings: UserEntryBindings;
  runs: SessionRunLifecycle;
  invalidate: () => void;
}

/** Publishes the Protocol-safe extension error and its optional observation through the same boundary. */
export function publishHostExtensionError(
  error: { extensionPath: string; event: string; error: string },
  stream: SessionStreamHub,
  operation: HostOperation,
): void {
  const payload: PiExtensionError = { type: "extension_error", ...error };
  stream.publish(payload);
  operation.trace?.extensionError(error);
}

/** Publishes committed call state; a projection failure fences the owning Host. */
export function observeCommittedToolState(
  runs: SessionRunLifecycle,
  publish: () => void,
  isInvalid: () => boolean,
  onFailure: (error: unknown) => void,
): () => void {
  return runs.subscribeEvents((events) => {
    if (isInvalid() || !events.some((event) => event.type === "tool.status_changed")) return;
    try {
      publish();
    } catch (error) {
      onFailure(error);
      throw error;
    }
  });
}

/**
 * 在模式或实施 Entry 追加成功后立即刷新列表投影，不等待本次模型回复结束。
 * @param entry - 已确认持久化的 Pi Entry；其他类型不触发刷新。
 * @param reconcile - 同步更新 Host 元数据及发布状态，失败由追加观察器处理。
 */
export function reconcileHostMode(entry: SessionEntry, reconcile: () => void): void {
  if (
    (entry.type === "custom" && entry.customType === PLAN_MODE_ENTRY_TYPE) ||
    (entry.type === "custom_message" && entry.customType === PLAN_EXECUTION_ENTRY_TYPE)
  )
    reconcile();
}

/** Publishes Pi runtime events after the Host's durable boundaries and updates derived image progress. */
export function acceptHostEvent(event: AgentSessionEvent, options: HostEventOptions): void {
  if (options.isInvalid()) return;
  // Pi 可能独立进入压缩或自动重试，不能只依赖 Run 的持久终态。
  if (
    event.type === "agent_start" ||
    event.type === "agent_settled" ||
    event.type === "compaction_start" ||
    event.type === "compaction_end" ||
    event.type === "auto_retry_start" ||
    event.type === "auto_retry_end"
  )
    options.onBusyChange();
  try {
    options.runs.acceptEvent(event);
    publishHostEvent(event, options);
  } catch (error) {
    options.operation.recordFailure(error, eventFailureStage(event));
    options.invalidate();
    throw error;
  }
}

function publishHostEvent(event: AgentSessionEvent, options: HostEventOptions): void {
  // Host publishes terminal state only after durable stop handling finishes.
  if (event.type === "agent_settled" && options.operation.response) {
    options.operation.response.settledEvent = event;
    return;
  }
  // Pi's message_end and root tool end precede native persistence. Only preview deltas pass here.
  const uncommitted =
    event.type === "message_end" ||
    event.type === "tool_execution_end" ||
    (event.type === "message_start" && event.message.role !== "assistant") ||
    (event.type === "message_update" &&
      (event.assistantMessageEvent.type === "done" ||
        event.assistantMessageEvent.type === "error"));
  if (!uncommitted) {
    options.stream.publishAgentEvent(event);
  }
  const measurement = options.operation.observeModelEvent(event);
  options.operation.trace?.accept(event, measurement);
  if (event.type === "message_end" && event.message.role === "user") {
    // 等新输入提交后同步任务重置；模型统计在 Assistant 追加完成后发布。
    queueMicrotask(() => options.reconcile());
  }
  if (
    event.type === "agent_settled" ||
    event.type === "compaction_end" ||
    event.type === "session_info_changed" ||
    event.type === "thinking_level_changed"
  ) {
    options.reconcile();
  }
  if (event.type === "tool_execution_end") {
    options.approvedToolCalls.delete(event.toolCallId);
    if (event.parentToolCallId)
      options.runs.tools.assertChildCompleted(
        event.toolCallId,
        event.parentToolCallId,
        event.toolName,
      );
  }
  if (
    event.type === "tool_execution_update" &&
    [IMAGE_GENERATION_TOOL, "generate_image"].includes(event.toolName)
  )
    options.reconcile();
  if (
    (event.type === "tool_execution_start" || event.type === "tool_execution_end") &&
    [IMAGE_GENERATION_TOOL, "generate_image"].includes(event.toolName)
  ) {
    // 随工具开始展示占位；结束后等待 Pi 追加最终结果，再发布图片与终态。
    queueMicrotask(() => options.reconcile());
  }
  if (event.type === "message_end" && event.message.role === "user") {
    options.userEntryBindings.accept(event.message);
  }
}
