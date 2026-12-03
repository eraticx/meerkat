import {
  analyzeContinuationBranch,
  CONTINUATION_ENTRY_TYPE,
  RESPONSE_FILE_OPERATIONS_ENTRY_TYPE,
  responseFileChangesDataSchema,
  type LeadingContinuation,
  type PiAgentMessage,
  type PiAssistantMessage,
  type PiSessionEntry,
  type ResponseFileChangesData,
} from "@meerkat/protocol";

import { attachResponseFileChanges } from "@/features/project/state/response-file-change-state";

/** 回复组以持久化根 ID 为键；历史补页和流式片段均不会创建新的组标识。 */
export interface ResponseGroup {
  readonly id: string;
  readonly items: { entryId: string; message: PiAgentMessage }[];
  readonly continuation: boolean;
  readonly incomplete: boolean;
  readonly continueEntryId: string | null;
  readonly interrupted: boolean;
  readonly stopped: boolean;
  readonly streaming: PiAssistantMessage | null;
  readonly fileChanges: ResponseFileChangesData[];
}

/** Immutable history grouping plus the one group eligible for a streamed tail. */
export interface ResponseGroupState {
  readonly groups: readonly ResponseGroup[];
  readonly activeGroupIndex: number;
}

/** 仅为可能可继续的最新目标补必要祖先，不将分页缺失视作无后续事件。 */
export function needsContinuationHistory(branch: readonly PiSessionEntry[]): boolean {
  const latest = branch.findLast(
    (entry) =>
      entry.type === "custom_message" ||
      entry.type === "compaction" ||
      entry.type === "branch_summary" ||
      (entry.type === "message" && entry.message.role !== "toolResult"),
  );
  const potential =
    !latest ||
    (latest?.type === "custom_message" && latest.customType === CONTINUATION_ENTRY_TYPE) ||
    (latest?.type === "message" &&
      latest.message.role === "assistant" &&
      latest.message.stopReason === "error");
  return Boolean(
    potential &&
    branch[0]?.parentId &&
    !branch.some(
      (entry) =>
        entry.type === "compaction" ||
        entry.type === "branch_summary" ||
        (entry.type === "message" && entry.message.role === "user"),
    ),
  );
}

/** 根据完整关联或服务器页边界合并显示，隐藏标记和停止记录始终不产生文本。 */
export function buildResponseGroups(
  branch: readonly PiSessionEntry[],
  leading: LeadingContinuation | null,
  streaming: PiAssistantMessage | null,
): readonly ResponseGroup[] {
  return withStreamingResponseGroups(buildResponseGroupState(branch, leading), streaming);
}

/** Analyzes persisted history only; callers retain this result while streaming text changes. */
export function buildResponseGroupState(
  branch: readonly PiSessionEntry[],
  leading: LeadingContinuation | null,
): ResponseGroupState {
  const analysis = analyzeContinuationBranch(branch, leading);
  const positions = new Map(branch.map((entry, index) => [entry.id, index]));
  const lastMarkers = new Map<string, { id: string; position: number }>();
  const rows: ResponseGroup[] = [];
  const byId = new Map<string, ResponseGroup>();
  const fileChanges: ResponseFileChangesData[] = [];
  for (const [position, entry] of branch.entries()) {
    const boundary = analysis.groups.get(entry.id);
    if (entry.type === "custom_message" && boundary)
      lastMarkers.set(boundary.rootEntryId, { id: entry.id, position });
    let message: PiAgentMessage | undefined;
    if (entry.type === "custom" && entry.customType === RESPONSE_FILE_OPERATIONS_ENTRY_TYPE) {
      const parsed = responseFileChangesDataSchema.safeParse(entry.data);
      if (parsed.success) fileChanges.push(parsed.data);
      continue;
    } else if (entry.type === "message") message = entry.message;
    else if (entry.type === "custom_message" && entry.customType !== CONTINUATION_ENTRY_TYPE) {
      message = {
        role: "custom",
        customType: entry.customType,
        content: entry.content,
        display: entry.display,
        details: entry.details,
        timestamp: Date.parse(entry.timestamp),
      };
    } else if (!boundary) continue;
    const id = boundary?.rootEntryId ?? entry.id;
    let row = byId.get(id);
    if (!row) {
      row = {
        id,
        items: [],
        continuation: Boolean(boundary),
        incomplete: Boolean(boundary && !positions.has(id)),
        continueEntryId: null,
        interrupted: false,
        stopped: false,
        streaming: null,
        fileChanges: [],
      };
      rows.push(row);
      byId.set(id, row);
    }
    if (message) row.items.push({ entryId: entry.id, message });
  }
  const owners = new Map(
    rows.flatMap((row) => row.items.map(({ entryId }) => [entryId, row] as const)),
  );
  attachResponseFileChanges(branch, owners, fileChanges);
  const groups = rows.map((row) => {
    const lastAssistant = row.items.findLast(({ message }) => message.role === "assistant");
    const candidate = analysis.candidate;
    const ownsCandidate = candidate && candidate.details.rootEntryId === row.id;
    const marker = lastMarkers.get(row.id);
    const markerIndex = marker?.position ?? -1;
    const awaitingAssistant =
      markerIndex >= 0 &&
      (!lastAssistant || (positions.get(lastAssistant.entryId) ?? -1) <= markerIndex);
    return {
      ...row,
      continueEntryId: ownsCandidate ? candidate.entryId : null,
      interrupted: Boolean(ownsCandidate && candidate.details.recoveryOfEntryId),
      stopped: Boolean(
        (lastAssistant &&
          (analysis.stopped.has(lastAssistant.entryId) ||
            (lastAssistant.message.role === "assistant" &&
              lastAssistant.message.stopReason === "aborted"))) ||
        (awaitingAssistant && marker && analysis.stopped.has(marker.id)),
      ),
    };
  });
  return {
    groups,
    activeGroupIndex: groups.findIndex((row) => row.id === analysis.activeGroup?.rootEntryId),
  };
}

/** Attaches only the changing tail, reusing all completed group objects and their file summaries. */
export function withStreamingResponseGroups(
  state: ResponseGroupState,
  streaming: PiAssistantMessage | null,
): readonly ResponseGroup[] {
  const group = state.groups[state.activeGroupIndex];
  if (!streaming || !group) return state.groups;
  const groups = [...state.groups];
  groups[state.activeGroupIndex] = { ...group, streaming };
  return groups;
}

/** 复制只组合该组按 Entry 顺序产生的 Assistant 文本。 */
export function responseGroupText(group: ResponseGroup): string {
  return group.items
    .flatMap(({ message }) =>
      message.role === "assistant"
        ? message.content.flatMap((block) => (block.type === "text" ? [block.text] : []))
        : [],
    )
    .join("\n\n");
}
