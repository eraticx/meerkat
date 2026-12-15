import {
  PLAN_EXECUTION_ENTRY_TYPE,
  planExecutionDetailsSchema,
  type ImageRequestState,
  type LeadingContinuation,
  type PiSessionEntry,
  type SessionSnapshot,
  type ToolInvocationSummary,
} from "@meerkat/protocol";
import { withPlanExecution } from "@/features/session/lib/session-plan-execution";
import { mergeImageRequests } from "@/features/image-generation/state/session-image-state";
import type { SessionView } from "./session-store";
import { indexBranchTools } from "./session-tool-identity";
import { appendNativeToolViews } from "./session-native-tools";

const loadedBranches = new WeakMap<
  readonly PiSessionEntry[],
  { leafId: string | null; branch: readonly PiSessionEntry[] }
>();

/** 追加后端确认的 Entry，清理匹配的流式副本，并即时投影有效的实施接受记录。 */
export function appendSessionEntry(view: SessionView, entry: PiSessionEntry): SessionView {
  const alreadyAppended = view.entries.some(({ id }) => id === entry.id);
  const isStreamingCopy =
    entry.type === "message" &&
    entry.message.role === "assistant" &&
    view.streamingMessage?.timestamp === entry.message.timestamp;
  if (alreadyAppended) {
    return isStreamingCopy ? { ...view, streamingMessage: null } : view;
  }
  const childIndex = view.entries.findIndex((candidate) => candidate.parentId === entry.id);
  const next = {
    ...view,
    entries:
      childIndex < 0
        ? [...view.entries, entry]
        : [...view.entries.slice(0, childIndex), entry, ...view.entries.slice(childIndex)],
    leafId: entry.id,
    streamingMessage: isStreamingCopy ? null : view.streamingMessage,
  };
  if (
    entry.type === "custom_message" &&
    entry.customType === PLAN_EXECUTION_ENTRY_TYPE &&
    !entry.display
  ) {
    const parsed = planExecutionDetailsSchema.safeParse(entry.details);
    if (parsed.success) return withPlanExecution(next, parsed.data);
  }
  return next;
}

/** 工具调用的可丢弃展示投影；最终结果和执行耗时来自 Pi Entry。 */
export interface SessionToolView {
  /** Stable message-level identity, also used for React keys and expansion state. */
  readonly key: string;
  readonly parentKey?: string;
  /** Persisted control identity, when supplied by the runtime metadata projection. */
  readonly invocationId?: string;
  readonly messageId?: string;
  /** 图片请求卡片已展示原图时，工具记录只展示执行文本。 */
  readonly hideImages?: boolean;
  readonly toolCallId: string;
  /** Explicit live parent, or the model-issued root for a persisted bounded summary. */
  readonly parentToolCallId?: string;
  readonly children?: readonly SessionToolView[];
  readonly toolName: string;
  readonly args: unknown;
  readonly partialResult?: unknown;
  readonly result?: unknown;
  readonly isError?: boolean;
  /** Pi 记录的实际执行耗时（毫秒）；旧结果可缺失，不包含审批等待。 */
  readonly durationMs?: number;
  /** 收到工具开始事件时的单调时钟值，仅用于当前页面的等待计时。 */
  readonly startedAt?: number;
  /** Preparing is a display-only phase before Pi starts a streamed tool call. */
  readonly status: "preparing" | "pending" | "running" | "completed";
}

/** 快照历史与同会话已有视图无损合并后的分支及分页投影。 */
export interface MergedSnapshotHistory {
  readonly entries: readonly PiSessionEntry[];
  readonly leafId: string | null;
  readonly pendingLeafId: string | null;
  readonly pendingSnapshotBodyIds: readonly string[];
  readonly historyCursor: string | null;
  readonly historyLeafId: string | null;
  readonly historyEntryId: string | null;
  readonly leadingContinuation: LeadingContinuation | null;
  readonly imageRequests: readonly ImageRequestState[];
}

const MAX_MERGED_SNAPSHOT_ENTRIES = 200;

/** 预取与详情快照共用分支和分页边界，不需要伪造会话运行状态。 */
type HistoryWindow = Pick<
  SessionSnapshot,
  | "entries"
  | "entryOrder"
  | "entryReferences"
  | "leafId"
  | "historyCursor"
  | "leadingContinuation"
  | "imageRequests"
>;

/**
 * 合并新快照与同会话已有渲染视图：
 * 1) 复用与 `entryReferences` 同 `(id, parentId)` 的不可变正文，避免重连断链；
 * 2) 仅在线性分支延续且总条数未超过保留上限时保留已翻页加载的更早历史及游标，分叉/替换或超限时回退最新快照边界；
 * 3) 若新快照仍有未补齐引用导致断链，在旧视图可用时暂留旧叶节点并将目标写入 `pendingLeafId`。
 * @param snapshot - 后端下发的最新权威快照。
 * @param previous - 同一会话当前内存中的渲染视图，首次加载时为 `undefined`。
 * @returns 合并后的条目列表、安全叶节点、未补齐引用队列与分页元数据。
 */
export function mergeSnapshotHistory(
  snapshot: HistoryWindow,
  previous: SessionView | undefined,
): MergedSnapshotHistory {
  const previousById = new Map((previous?.entries ?? []).map((entry) => [entry.id, entry]));
  const inlineById = new Map(snapshot.entries.map((entry) => [entry.id, entry]));
  const refById = new Map((snapshot.entryReferences ?? []).map((ref) => [ref.id, ref]));
  const reusedById = new Map<string, PiSessionEntry>();
  const missingRefIds: string[] = [];

  for (const reference of snapshot.entryReferences ?? []) {
    const existing = previousById.get(reference.id);
    if (existing && existing.parentId === reference.parentId) {
      reusedById.set(reference.id, existing);
    } else {
      missingRefIds.push(reference.id);
    }
  }

  const pageEntries: PiSessionEntry[] = snapshot.entryOrder
    ? snapshot.entryOrder.flatMap((id) => {
        const entry = inlineById.get(id) ?? reusedById.get(id);
        return entry ? [entry] : [];
      })
    : [...snapshot.entries];
  const pageFirstId = snapshot.entryOrder?.[0] ?? snapshot.entries[0]?.id ?? null;
  const pageFirstParentId = pageFirstId
    ? (inlineById.get(pageFirstId)?.parentId ??
      refById.get(pageFirstId)?.parentId ??
      reusedById.get(pageFirstId)?.parentId ??
      null)
    : null;

  const parentIdOf = (id: string): string | null | undefined => {
    const inline = inlineById.get(id);
    if (inline) return inline.parentId;
    const reference = refById.get(id);
    if (reference) return reference.parentId;
    const cached = previousById.get(id);
    if (cached) return cached.parentId;
    return undefined;
  };

  const hasAncestor = (fromId: string | null, targetId: string): boolean => {
    const seen = new Set<string>();
    let current = fromId;
    while (current && !seen.has(current)) {
      if (current === targetId) return true;
      seen.add(current);
      const parent = parentIdOf(current);
      if (parent === undefined) return false;
      current = parent;
    }
    return false;
  };

  let entries: readonly PiSessionEntry[] = pageEntries;
  let historyCursor = snapshot.historyCursor;
  let historyLeafId = snapshot.leafId;
  let historyEntryId = pageFirstId;
  let leadingContinuation = snapshot.leadingContinuation;
  let imageRequests = mergeImageRequests([], snapshot.imageRequests ?? []);

  if (
    previous?.hasSnapshot &&
    previous.historyLeafId !== null &&
    previous.historyEntryId !== null &&
    pageFirstId !== null &&
    pageFirstId !== previous.historyEntryId &&
    pageFirstParentId !== null &&
    hasAncestor(snapshot.leafId, previous.historyLeafId)
  ) {
    const maxOlderCount = Math.max(0, MAX_MERGED_SNAPSHOT_ENTRIES - pageEntries.length);
    const olderReversed: PiSessionEntry[] = [];
    let reachedBoundary = false;
    let cursor: string | null = pageFirstParentId;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor) && olderReversed.length < maxOlderCount) {
      seen.add(cursor);
      const entry = previousById.get(cursor);
      if (!entry) break;
      olderReversed.push(entry);
      if (entry.id === previous.historyEntryId) {
        reachedBoundary = true;
        break;
      }
      cursor = entry.parentId;
    }
    if (reachedBoundary && olderReversed.length > 0) {
      const pageIds = new Set(pageEntries.map(({ id }) => id));
      const olderEntries = olderReversed.reverse().filter(({ id }) => !pageIds.has(id));
      entries = [...olderEntries, ...pageEntries];
      historyCursor = previous.historyCursor;
      historyLeafId = previous.historyLeafId;
      historyEntryId = previous.historyEntryId;
      leadingContinuation = previous.leadingContinuation;
      imageRequests = mergeImageRequests(previous.imageRequests, snapshot.imageRequests ?? []);
    }
  }

  let leafId = snapshot.leafId;
  let pendingLeafId: string | null = null;
  if (missingRefIds.length > 0 && previous?.hasHydratedSnapshot && previous.leafId !== null) {
    const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
    if (
      !isContiguousBranch(entriesById, snapshot.leafId, historyEntryId) &&
      isContiguousBranch(entriesById, previous.leafId, historyEntryId)
    ) {
      leafId = previous.leafId;
      pendingLeafId = snapshot.leafId;
    }
  }

  return {
    entries,
    leafId,
    pendingLeafId,
    pendingSnapshotBodyIds: missingRefIds,
    historyCursor,
    historyLeafId,
    historyEntryId,
    leadingContinuation,
    imageRequests,
  };
}

/** Checks that every node from `startId` back to `boundaryId` (or root) is present in `entriesById`. */
function isContiguousBranch(
  entriesById: ReadonlyMap<string, PiSessionEntry>,
  startId: string | null,
  boundaryId: string | null,
): boolean {
  if (startId === null) return true;
  const seen = new Set<string>();
  let current: string | null = startId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const entry = entriesById.get(current);
    if (!entry) return false;
    if (entry.id === boundaryId || entry.parentId === null) return true;
    current = entry.parentId;
  }
  return false;
}

/** Resolves an immutable loaded page once per leaf; weak ownership releases superseded page indexes. */
export function buildSessionBranch(
  entries: readonly PiSessionEntry[],
  leafId: string | null,
): readonly PiSessionEntry[] {
  const cached = loadedBranches.get(entries);
  if (cached?.leafId === leafId) return cached.branch;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch: PiSessionEntry[] = [];
  const seen = new Set<string>();
  let id = leafId;
  while (id && !seen.has(id)) {
    seen.add(id);
    const entry = byId.get(id);
    if (!entry) break;
    branch.push(entry);
    id = entry.parentId;
  }
  branch.reverse();
  loadedBranches.set(entries, { leafId, branch });
  return branch;
}

/**
 * Rebuilds tool views and recorded durations from the loaded branch; missing durations stay absent.
 * @param observedTools - Optional live views for pending calls; loaded Entry inputs remain authoritative.
 * @returns Branch tool views, including known live clocks without inventing missing start times.
 */
export function collectEntryTools(
  sessionId: string,
  entries: readonly PiSessionEntry[],
  leafId: string | null,
  pendingIds: readonly string[] = [],
  observedTools?: Readonly<Record<string, SessionToolView>>,
  invocations: Readonly<Record<string, ToolInvocationSummary>> = {},
): Record<string, SessionToolView> {
  const branch = buildSessionBranch(entries, leafId);
  const index = indexBranchTools(sessionId, branch);
  const pending = new Set(
    pendingIds.flatMap((id) => {
      const call = index.active.get(id);
      return call ? [call.key] : [];
    }),
  );
  const tools: Record<string, SessionToolView> = {};
  for (const [key, { messageId, call }] of index.calls) {
    const result = index.results.get(key)?.result;
    const observed = observedTools?.[key];
    tools[key] =
      !result && pending.has(key) && observed?.status === "running"
        ? { ...observed, args: call.arguments }
        : {
            key,
            messageId,
            toolCallId: call.id,
            toolName: call.name,
            args: call.arguments,
            ...(result
              ? {
                  result: { content: result.content, details: result.details },
                  isError: result.isError,
                  ...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
                  status: "completed" as const,
                }
              : { status: "pending" as const }),
          };
  }
  for (const { key, messageId, result } of index.results.values()) {
    tools[key] ??= {
      key,
      toolCallId: result.toolCallId,
      toolName: result.toolName,
      args: {},
      ...(messageId ? { messageId } : {}),
      result: { content: result.content, details: result.details },
      isError: result.isError,
      status: "completed",
      ...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
    };
  }

  const children = new Map<string, SessionToolView[]>();
  for (const child of Object.values(observedTools ?? {})) {
    if (!child.parentKey) continue;
    const siblings = children.get(child.parentKey) ?? [];
    siblings.push(child);
    children.set(child.parentKey, siblings);
  }
  const retained = new Set<string>();
  const retainChildren = (parentKey: string) => {
    if (retained.has(parentKey)) return;
    retained.add(parentKey);
    for (const child of children.get(parentKey) ?? []) {
      tools[child.key] ??= child;
      retainChildren(child.key);
    }
  };
  for (const key of pending) retainChildren(key);
  appendNativeToolViews(branch, tools, invocations, observedTools);
  return tools;
}
