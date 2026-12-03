import {
  IMAGE_GENERATION_TOOL,
  type ImageRequestState,
  sessionPlanSchema,
  type PiAgentMessage,
  type PiAssistantMessage,
  type PiSessionEntry,
  type SessionPlan,
} from "@meerkat/protocol";

import {
  indexBranchTools,
  toolViewKey,
  transientToolViewKey,
  type BranchToolIndex,
} from "@/features/session/state/session-tool-identity";
import type {
  ResponseGroup,
  ResponseGroupState,
} from "@/features/session/state/session-continuation";
import type { SessionToolView } from "@/features/session/state/session-store";
import { createConversationRenderContext } from "./conversation-render-context";

export type ToolRunItem =
  | { readonly kind: "tool"; readonly tool: SessionToolView }
  | { readonly kind: "thinking"; readonly id: string; readonly text: string };

export type ConversationRenderItem =
  | {
      readonly kind: "message";
      readonly id: string;
      readonly entryId?: string;
      readonly message: PiAgentMessage;
      readonly streaming?: boolean;
      readonly entering?: boolean;
      /** 本地消息允许图片从上传暂存区加载。 */
      readonly pending?: boolean;
      /** 本地提交失败原因；存在时显示重新发送入口。 */
      readonly sendError?: string;
    }
  | { readonly kind: "tools"; readonly id: string; readonly items: readonly ToolRunItem[] }
  | { readonly kind: "image"; readonly id: string; readonly state: ImageRequestState }
  | { readonly kind: "plans"; readonly id: string; readonly plans: readonly SessionPlan[] }
  | {
      readonly kind: "footer";
      readonly id: string;
      readonly group: ResponseGroup;
      readonly active: boolean;
      readonly showFileChanges: boolean;
      readonly showCopy: boolean;
    }
  | { readonly kind: "anchor"; readonly id: string };

/** A stable history prefix plus a resumable projection of only the changing response suffix. */
export interface ConversationRenderProjection {
  readonly historyItems: readonly ConversationRenderItem[];
  projectStreamingTail(streaming: PiAssistantMessage | null): readonly ConversationRenderItem[];
}

/**
 * Projects committed history once and checkpoints pending tool/thinking/plan grouping before the live tail.
 * @param grouping - Persisted response groups and the exact group eligible for streaming output.
 * @param hasStreaming - Rebuild only when a response opens/closes; text changes use projectStreamingTail.
 * @returns Stable historical rows and a tail projector preserving copy, continuation and turn boundaries.
 */
export function prepareConversationRenderItems(
  sessionId: string,
  branch: readonly PiSessionEntry[],
  grouping: ResponseGroupState,
  tools: Readonly<Record<string, SessionToolView>>,
  active: boolean,
  continuing: boolean,
  optimistic: readonly {
    entryId: string;
    message: PiAgentMessage;
    pending: boolean;
    sendError?: string;
  }[],
  hasStreaming: boolean,
  plans: readonly SessionPlan[],
  imageRequests: readonly ImageRequestState[] = [],
  callIndex: BranchToolIndex = indexBranchTools(sessionId, branch),
): ConversationRenderProjection {
  const groups = grouping.groups;
  const hasPendingMessage = optimistic.some((message) => !message.sendError);
  const liveGroup = hasStreaming ? groups[grouping.activeGroupIndex] : undefined;
  const ungroupedStreaming = hasStreaming && !liveGroup;
  let rows: ConversationRenderItem[] = [];
  const {
    requestsByCall,
    nestedImagesByMessage,
    unanchoredImages,
    displayTool,
    plansById,
    knownCalls,
    positions,
    latestTurnBoundary,
  } = createConversationRenderContext(sessionId, branch, tools, plans, imageRequests, callIndex);
  let shownRequests = new Set<string>();
  let savedRequests: ReadonlySet<string> = new Set();
  /** 在真实工具调用的位置展示图片进度，未执行的默认设置不产生卡片。 */
  const appendImageForCall = (key: string): boolean => {
    const state = requestsByCall.get(key);
    if (!state) return false;
    appendImage(state);
    return true;
  };
  const appendImage = (state: ImageRequestState) => {
    const id = `image:${state.originSessionId}:${state.requestId}`;
    if (!savedRequests.has(id) && !shownRequests.has(id)) {
      flush();
      rows.push({ kind: "image", id, state });
      shownRequests.add(id);
    }
  };
  let seenCalls = new Set<string>();
  let savedCalls: ReadonlySet<string> = new Set();
  const hasSeenCall = (key: string) => savedCalls.has(key) || seenCalls.has(key);
  let turnPlans = new Map<string, SessionPlan>();
  let turnPlanEntryId: string | null = null;
  /** 记录一次成功保存的计划；同一计划多次保存只保留一张卡片，操作使用最新版本。 */
  const registerTurnPlan = (details: unknown, entryId: string) => {
    if (!details || typeof details !== "object" || !("plan" in details)) return;
    const parsed = sessionPlanSchema.safeParse(details["plan"]);
    if (!parsed.success) return;
    turnPlanEntryId ??= entryId;
    turnPlans.set(parsed.data.id, plansById.get(parsed.data.id) ?? parsed.data);
  };
  /** 脚本内嵌套的 write_plan 没有独立 toolResult，从子调用结果补收计划。 */
  const collectNestedPlans = (tool: SessionToolView, entryId: string) => {
    for (const child of tool.children ?? []) {
      if (child.toolName === "write_plan" && child.isError !== true) {
        const result = child.result;
        registerTurnPlan(
          result && typeof result === "object" && "details" in result ? result.details : undefined,
          entryId,
        );
      }
      collectNestedPlans(child, entryId);
    }
  };
  let run: ToolRunItem[] = [];
  let looseThinking: Extract<ConversationRenderItem, { kind: "message" }>[] = [];
  let sharedRun = false;
  let sharedThinking = false;
  const toolRows = new WeakMap<
    readonly ToolRunItem[],
    Extract<ConversationRenderItem, { kind: "tools" }>
  >();
  const footerRows = new Map<ResponseGroup, Extract<ConversationRenderItem, { kind: "footer" }>>();
  const pushRun = (...items: ToolRunItem[]) => {
    if (sharedRun) run = [...run];
    sharedRun = false;
    run.push(...items);
  };

  const flush = () => {
    if (run.length) {
      let row = toolRows.get(run);
      if (!row) {
        const first = run.find((item) => item.kind === "tool");
        if (first?.kind === "tool") {
          row = { kind: "tools", id: `tools:${first.tool.key}`, items: run };
          toolRows.set(run, row);
        }
      }
      if (row) rows.push(row);
      run = [];
      sharedRun = false;
    }
    rows.push(...looseThinking);
    looseThinking = [];
    sharedThinking = false;
  };

  /** 一轮结束后集中展示已保存的计划；同一计划多次保存只保留一张卡片。 */
  const flushTurnPlans = () => {
    if (!turnPlans.size) return;
    flush();
    rows.push({
      kind: "plans",
      id: `plans:${turnPlanEntryId}`,
      plans: [...turnPlans.values()],
    });
    turnPlans.clear();
    turnPlanEntryId = null;
  };

  const appendAssistant = (
    message: PiAssistantMessage,
    id: string,
    entryId?: string,
    streaming = false,
  ) => {
    let lastTextIndex = -1;
    for (const [index, block] of message.content.entries()) {
      const callKey =
        block.type === "toolCall"
          ? entryId
            ? toolViewKey(sessionId, entryId, block.id)
            : transientToolViewKey(sessionId, "preview", id, block.id)
          : "";
      if (block.type === "text") {
        if (!block.text.trim()) continue;
        flush();
        rows.push({
          kind: "message",
          id: `${id}:text:${index}`,
          ...(entryId ? { entryId } : {}),
          message: { ...message, content: [block] },
        });
        lastTextIndex = rows.length - 1;
      } else if (block.type === "thinking") {
        if (!block.thinking.trim()) continue;
        const thinkingId = `${id}:thinking:${index}`;
        if (run.length) pushRun({ kind: "thinking", id: thinkingId, text: block.thinking });
        else {
          if (sharedThinking) looseThinking = [...looseThinking];
          sharedThinking = false;
          looseThinking.push({
            kind: "message",
            id: thinkingId,
            ...(entryId ? { entryId } : {}),
            // 只将当前正在写入的思考标为流式，后续正文出现时恢复已完成展示。
            ...(streaming && index === message.content.length - 1 ? { streaming: true } : {}),
            message: { ...message, content: [block] },
          });
        }
      } else if (!hasSeenCall(callKey)) {
        if (block.name === IMAGE_GENERATION_TOOL && appendImageForCall(callKey)) {
          seenCalls.add(callKey);
          continue;
        }
        if (looseThinking.length) {
          pushRun(
            ...looseThinking.map((item) => ({
              kind: "thinking" as const,
              id: item.id,
              text:
                item.message.role === "assistant" && item.message.content[0]?.type === "thinking"
                  ? item.message.content[0].thinking
                  : "",
            })),
          );
          looseThinking = [];
          sharedThinking = false;
        }
        seenCalls.add(callKey);
        pushRun({
          kind: "tool",
          tool: displayTool(
            tools[callKey] ?? {
              key: callKey,
              ...(entryId ? { messageId: entryId } : {}),
              toolCallId: block.id,
              toolName: block.name,
              args: block.arguments,
              status: streaming ? "preparing" : "pending",
            },
          ),
        });
      }
    }
    if (streaming && lastTextIndex >= 0) {
      const item = rows[lastTextIndex];
      if (item?.kind === "message") rows[lastTextIndex] = { ...item, streaming: true };
    }
  };

  const latestResponseGroup = groups.findLast(
    (group) =>
      group === liveGroup ||
      group.continuation ||
      group.items.some(({ message }) => message.role !== "toolResult"),
  );
  const facts = new Map(
    groups.map((group) => {
      const last = group.items.findLast(({ message }) => message.role === "assistant")?.message;
      const groupActive =
        Boolean(last || group === liveGroup || group.continuation) &&
        active &&
        !hasPendingMessage &&
        (group === liveGroup ||
          (!ungroupedStreaming && group === latestResponseGroup) ||
          Boolean(group.continueEntryId && continuing));
      const turnSettled =
        (!active && !continuing && !hasStreaming) ||
        hasPendingMessage ||
        !group.items.some(
          ({ entryId, message }) =>
            message.role === "assistant" && (positions.get(entryId) ?? -1) > latestTurnBoundary,
        );
      return [
        group,
        {
          group,
          active: groupActive,
          error: Boolean(
            last?.role === "assistant" && last.stopReason === "error" && last.errorMessage,
          ),
          timestamps: new Set(
            group.items.flatMap(({ message }) =>
              message.role === "assistant" ? [message.timestamp] : [],
            ),
          ),
          showFileChanges: !groupActive && turnSettled && group.fileChanges.length > 0,
          // 工具调用消息属于过程输出，最终回复在整轮结束后才提供复制。
          showCopy:
            !groupActive &&
            turnSettled &&
            (group.incomplete ||
              (last?.role === "assistant" &&
                last.stopReason !== "toolUse" &&
                group.items.some(
                  ({ message }) =>
                    message.role === "assistant" &&
                    message.content.some((block) => block.type === "text" && block.text.trim()),
                ))),
        },
      ] as const;
    }),
  );
  type GroupTail = NonNullable<ReturnType<typeof facts.get>>;
  let previousPosition = -1;
  const appendGroup = (group: ResponseGroup): GroupTail => {
    const firstPosition = positions.get(group.items[0]?.entryId ?? "") ?? previousPosition;
    if (
      branch
        .slice(previousPosition + 1, firstPosition)
        .some((entry) => ["compaction", "branch_summary"].includes(entry.type))
    )
      flush();
    if (group.continuation) rows.push({ kind: "anchor", id: group.id });
    for (const { entryId, message } of group.items) {
      if (message.role === "user" || message.role === "custom") flushTurnPlans();
      if (message.role === "assistant") {
        appendAssistant(
          message,
          entryId,
          entryId.startsWith("stream:") ? undefined : entryId,
          entryId.startsWith("stream:"),
        );
        for (const state of nestedImagesByMessage.get(entryId) ?? []) appendImage(state);
      } else if (message.role === "toolResult") {
        const callKey =
          callIndex.resultKeys.get(entryId) ??
          transientToolViewKey(sessionId, "result", entryId, message.toolCallId);
        if (message.toolName === IMAGE_GENERATION_TOOL && appendImageForCall(callKey)) {
          seenCalls.add(callKey);
        } else if (!knownCalls.has(callKey) && !hasSeenCall(callKey)) {
          flush();
          rows.push({
            kind: "tools",
            id: `tools:${callKey}`,
            items: [
              {
                kind: "tool",
                tool: displayTool(
                  tools[callKey] ?? {
                    key: callKey,
                    toolCallId: message.toolCallId,
                    toolName: message.toolName,
                    args: {},
                    result: { content: message.content, details: message.details },
                    isError: message.isError,
                    status: "completed",
                  },
                ),
              },
            ],
          });
        }
        // 保存结果仅记录本轮关联，不打断工具分组；卡片操作使用计划的最新版本。
        if (message.toolName === "write_plan") {
          if (!message.isError) registerTurnPlan(message.details, entryId);
        } else {
          const view = tools[callKey];
          if (view) collectNestedPlans(displayTool(view), entryId);
        }
      } else if (message.role === "user" || (message.role === "custom" && message.display)) {
        flush();
        rows.push({ kind: "message", id: entryId, entryId, message });
      }
      const position = positions.get(entryId);
      if (position !== undefined) previousPosition = position;
    }
    const fact = facts.get(group);
    if (!fact) throw new Error("Response group has no prepared render facts.");
    return fact;
  };
  const finishGroup = ({
    group,
    active: groupActive,
    error,
    showFileChanges,
    showCopy,
  }: GroupTail) => {
    if (
      groupActive ||
      group.stopped ||
      group.interrupted ||
      error ||
      group.continueEntryId ||
      showFileChanges ||
      showCopy
    ) {
      if (showCopy) flushTurnPlans();
      flush();
      const footer: Extract<ConversationRenderItem, { kind: "footer" }> = footerRows.get(group) ?? {
        kind: "footer",
        id: `footer:${group.id}`,
        group,
        active: groupActive,
        showFileChanges,
        showCopy,
      };
      footerRows.set(group, footer);
      rows.push(footer);
    }
  };
  let pendingGroup: GroupTail | null = null;
  let nextGroup = 0;
  for (; nextGroup < groups.length; nextGroup += 1) {
    const group = groups[nextGroup];
    if (!group) continue;
    const tail = appendGroup(group);
    if (group === liveGroup) {
      pendingGroup = tail;
      nextGroup += 1;
      break;
    }
    finishGroup(tail);
  }
  const finish = (streaming: PiAssistantMessage | null) => {
    if (pendingGroup) {
      if (streaming && !pendingGroup.timestamps.has(streaming.timestamp))
        appendAssistant(streaming, `stream:${pendingGroup.group.id}`, undefined, true);
      finishGroup(pendingGroup);
      for (let index = nextGroup; index < groups.length; index += 1) {
        const group = groups[index];
        if (group) finishGroup(appendGroup(group));
      }
    }
    for (const state of unanchoredImages) appendImage(state);
    if (optimistic.length) {
      flushTurnPlans();
      flush();
      for (const message of optimistic)
        rows.push({ kind: "message", id: message.entryId, ...message, entering: true });
    }
    if (ungroupedStreaming && streaming)
      appendAssistant(streaming, "stream:ungrouped", undefined, true);
    flush();
    // Plans stay deferred until the entire response, including its displayed tail, has closed.
    if (!active && !continuing && !hasStreaming) flushTurnPlans();
    return rows;
  };
  if (!hasStreaming) {
    const historyItems = finish(null);
    return { historyItems, projectStreamingTail: () => [] };
  }
  // 已提交正文不再承载复制入口，流式投影仅追加变化的尾部。
  const historyItems = rows;
  const checkpoint = {
    run,
    looseThinking,
    turnPlans,
    turnPlanEntryId,
    previousPosition,
  };
  savedCalls = seenCalls;
  savedRequests = shownRequests;
  return {
    historyItems,
    projectStreamingTail: (streaming) => {
      rows = [];
      run = checkpoint.run;
      looseThinking = checkpoint.looseThinking;
      sharedRun = true;
      sharedThinking = true;
      turnPlans = new Map(checkpoint.turnPlans);
      turnPlanEntryId = checkpoint.turnPlanEntryId;
      previousPosition = checkpoint.previousPosition;
      seenCalls = new Set();
      shownRequests = new Set();
      return finish(streaming);
    },
  };
}
