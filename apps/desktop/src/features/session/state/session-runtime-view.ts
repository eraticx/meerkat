import type { SessionView } from "./session-store";
import type { RuntimeDisplayFrame } from "./session-display-frame";
import {
  appendSessionEntry,
  buildSessionBranch,
  collectEntryTools,
  mergeSnapshotHistory,
} from "./session-entry-state";
import { reduceToolExecution } from "./session-tool-state";
import { updateNativeToolControls } from "./session-native-tools";
import { questionnaireDraftFor } from "./session-ui-state";
import { sessionPlanState } from "@/features/session/lib/session-plan-execution";
import {
  TOOL_INPUT_ENTRY_TYPE,
  type RunHandle,
  type SessionSnapshot,
  type SessionState,
  type ToolInvocationSummary,
} from "@meerkat/protocol";

/** Persistent identity and body-read state owned by the runtime display reducer. */
export interface SessionRuntimeViewState {
  /** Authoritative live Run and delivered cursor; transient text/UI never advance the cursor. */
  readonly activeRun: RunHandle | null;
  readonly runtimeCursor: string | null;
  /** Last HTTP-acknowledged Run identity; its captured status never overrides live control state. */
  readonly acceptedRun: RunHandle | null;
  /** Missing selected bodies suspend history-dependent actions while live text/control continue. */
  readonly pendingBodyIds: readonly string[];
  /** Snapshot entry references still missing from `entries`; cleared as bodies hydrate. */
  readonly pendingSnapshotBodyIds: readonly string[];
  /** True once a snapshot has hydrated its initial references without a broken branch. */
  readonly hasHydratedSnapshot: boolean;
  /** Latest authoritative leaf awaiting its body; unordered reads must not lose this navigation target. */
  readonly pendingLeafId: string | null;
  readonly toolInvocations: Readonly<Record<string, ToolInvocationSummary>>;
  readonly toolInvocationMarks: Readonly<Record<string, string>>;
}

/**
 * Initializes runtime metadata for a snapshot while retaining completed tool metadata and accepted Runs.
 * @param snapshot - Incoming authoritative snapshot, or omitted for an empty initial view.
 * @param previous - Existing view for the same Session, if already mounted in memory.
 * @param options - Resolved snapshot body queue and deferred leaf when new references are still loading.
 */
export function createRuntimeViewState(
  snapshot?: SessionSnapshot,
  previous?: SessionRuntimeViewState,
  options?: {
    readonly pendingSnapshotBodyIds?: readonly string[];
    readonly pendingLeafId?: string | null;
  },
): SessionRuntimeViewState {
  const pendingSnapshotBodyIds =
    options?.pendingSnapshotBodyIds ??
    snapshot?.entryReferences?.map((reference) => reference.id) ??
    [];
  const toolInvocations: Record<string, ToolInvocationSummary> = {};
  const toolInvocationMarks: Record<string, string> = {};
  if (previous) {
    for (const [id, call] of Object.entries(previous.toolInvocations)) {
      if (call.finishedAt === null) continue;
      toolInvocations[id] = call;
      const mark = previous.toolInvocationMarks[id];
      if (mark !== undefined) toolInvocationMarks[id] = mark;
    }
  }
  return {
    activeRun: snapshot?.activeRun ?? null,
    runtimeCursor: snapshot?.latestRecordId ?? null,
    acceptedRun: previous?.acceptedRun ?? snapshot?.activeRun ?? null,
    pendingBodyIds: pendingSnapshotBodyIds,
    pendingSnapshotBodyIds,
    hasHydratedSnapshot:
      Boolean(snapshot) &&
      ((previous?.hasHydratedSnapshot ?? false) || pendingSnapshotBodyIds.length === 0),
    pendingLeafId: options?.pendingLeafId ?? null,
    toolInvocations,
    toolInvocationMarks,
  };
}

/**
 * Projects an authoritative snapshot into a SessionView while preserving reusable entries,
 * linear paginated history, completed tool metadata, and live waiting clocks.
 * @param snapshot - Incoming authoritative Session snapshot.
 * @param previous - Existing in-memory view for the same Session, if any.
 */
export function viewFromSnapshot(
  snapshot: SessionSnapshot,
  previous: SessionView | undefined,
): SessionView {
  const merged = mergeSnapshotHistory(snapshot, previous);
  const runtimeState = createRuntimeViewState(snapshot, previous, {
    pendingSnapshotBodyIds: merged.pendingSnapshotBodyIds,
    pendingLeafId: merged.pendingLeafId,
  });
  const tools = collectEntryTools(
    snapshot.session.sessionId,
    merged.entries,
    merged.leafId,
    snapshot.pendingToolCallIds,
    snapshot.isStreaming ? previous?.tools : undefined,
    runtimeState.toolInvocations,
  );
  return {
    ...runtimeState,
    hasSnapshot: true,
    entries: merged.entries,
    currentTaskGroup: snapshot.currentTaskGroup,
    imageRequests: merged.imageRequests,
    ...sessionPlanState(snapshot),
    historyCursor: merged.historyCursor,
    historyLeafId: merged.historyLeafId,
    historyEntryId: merged.historyEntryId,
    historyPrependVersion: previous?.historyPrependVersion ?? 0,
    leadingContinuation: merged.leadingContinuation,
    leafId: merged.leafId,
    streamingMessage: snapshot.streamingMessage,
    performance: snapshot.performance ?? previous?.performance ?? null,
    cacheHitPercentage: snapshot.cacheHitPercentage ?? null,
    mode: snapshot.mode ?? "normal",
    steering: snapshot.steering,
    followUp: snapshot.followUp,
    tools,
    pendingUiRequest: snapshot.pendingUiRequest,
    questionnaireDraft: questionnaireDraftFor(
      snapshot.pendingUiRequest,
      previous?.questionnaireDraft,
    ),
    titleGenerationError: snapshot.titleGenerationError,
    extensionErrors: previous?.extensionErrors ?? [],
    extensionNotices: [],
    extensionStatuses: {},
    extensionWidgets: {},
    extensionTitle: null,
    isActive:
      snapshot.isStreaming ||
      snapshot.isCompacting ||
      snapshot.streamingMessage !== null ||
      snapshot.pendingToolCallIds.length > 0 ||
      snapshot.pendingUiRequest !== null,
    isConnected: true,
  };
}

/** Preserves live clocks while native bodies are pending; idle state rebuilds from saved bodies and exact call metadata. */
export function toolsFromSessionState(view: SessionView, state: SessionState) {
  return state.isStreaming || state.isCompacting || view.pendingBodyIds.length > 0
    ? view.tools
    : collectEntryTools(
        state.session.sessionId,
        view.entries,
        state.leafId,
        state.pendingToolCallIds,
        view.tools,
        view.toolInvocations,
      );
}

/** Runtime Entry arrival never moves navigation to an unrelated branch; control frames advance only saved cursors. */
export function reduceRuntimeView(
  view: SessionView,
  frame: RuntimeDisplayFrame,
  sessionId: string,
): SessionView {
  if (frame.event === "runtime_tool") {
    if (
      BigInt(frame.data.atRecordId) <
      BigInt(view.toolInvocationMarks[frame.data.invocationId] ?? "0")
    )
      return view;
    return reduceToolExecution(
      view,
      frame.data.event,
      sessionId,
      frame.data.messageId,
      frame.data.invocationId,
    );
  }
  if (frame.event === "runtime_invocations") {
    const toolInvocations = { ...view.toolInvocations };
    const toolInvocationMarks = { ...view.toolInvocationMarks };
    const changed: ToolInvocationSummary[] = [];
    const mark = frame.data.latestRecordId ?? "0";
    for (const call of frame.data.toolInvocations) {
      if (BigInt(toolInvocationMarks[call.id] ?? "0") > BigInt(mark)) continue;
      toolInvocations[call.id] = call;
      toolInvocationMarks[call.id] = mark;
      changed.push(call);
    }
    return {
      ...view,
      toolInvocations,
      toolInvocationMarks,
      tools: changed.some((call) => !view.toolInvocations[call.id])
        ? collectEntryTools(
            sessionId,
            view.entries,
            view.leafId,
            pendingCallIds(view),
            view.tools,
            toolInvocations,
          )
        : updateNativeToolControls(view.tools, changed, toolInvocations),
    };
  }
  if (frame.event === "runtime_body_queue") {
    const queued = new Set(frame.data);
    const pendingSnapshotBodyIds = view.pendingSnapshotBodyIds.filter((id) => queued.has(id));
    const hasHydratedSnapshot =
      view.hasHydratedSnapshot || (view.hasSnapshot && pendingSnapshotBodyIds.length === 0);
    const resolvesPendingLeaf =
      view.pendingLeafId !== null &&
      pendingSnapshotBodyIds.length === 0 &&
      view.entries.some(({ id }) => id === view.pendingLeafId);
    const nextLeafId = resolvesPendingLeaf ? view.pendingLeafId : view.leafId;
    const nextPendingLeafId = resolvesPendingLeaf ? null : view.pendingLeafId;
    const queueUnchanged =
      frame.data.length === view.pendingBodyIds.length &&
      frame.data.every((id, index) => id === view.pendingBodyIds[index]);
    const snapshotQueueUnchanged =
      pendingSnapshotBodyIds.length === view.pendingSnapshotBodyIds.length;
    if (
      queueUnchanged &&
      snapshotQueueUnchanged &&
      hasHydratedSnapshot === view.hasHydratedSnapshot &&
      nextLeafId === view.leafId &&
      nextPendingLeafId === view.pendingLeafId
    )
      return view;
    const pending = pendingCallIds(view);
    return {
      ...view,
      leafId: nextLeafId,
      pendingLeafId: nextPendingLeafId,
      pendingBodyIds: frame.data,
      pendingSnapshotBodyIds: snapshotQueueUnchanged
        ? view.pendingSnapshotBodyIds
        : pendingSnapshotBodyIds,
      hasHydratedSnapshot,
      ...(frame.data.length === 0 || resolvesPendingLeaf
        ? {
            tools: collectEntryTools(
              sessionId,
              view.entries,
              nextLeafId,
              pending,
              view.tools,
              view.toolInvocations,
            ),
          }
        : {}),
    };
  }
  if (frame.event === "runtime_draft") return { ...view, streamingMessage: frame.data };
  if (frame.event === "runtime_control")
    return {
      ...view,
      activeRun: frame.data.run,
      runtimeCursor: frame.data.recordId,
    };
  const entry = frame.data;
  const next = appendSessionEntry(view, entry);
  const pendingSnapshotBodyIds = view.pendingSnapshotBodyIds.includes(entry.id)
    ? view.pendingSnapshotBodyIds.filter((id) => id !== entry.id)
    : view.pendingSnapshotBodyIds;
  const hasHydratedSnapshot =
    view.hasHydratedSnapshot || (view.hasSnapshot && pendingSnapshotBodyIds.length === 0);
  // 初始快照断链期间挂起的叶节点等待全部缺失引用补齐后再推进，避免中途暴露残缺分支。
  const resolvesPendingLeaf =
    view.pendingLeafId !== null &&
    pendingSnapshotBodyIds.length === 0 &&
    (entry.id === view.pendingLeafId || next.entries.some(({ id }) => id === view.pendingLeafId));
  const nextLeafId = resolvesPendingLeaf
    ? view.pendingLeafId
    : pendingSnapshotBodyIds.length === 0 && entry.parentId === view.leafId
      ? entry.id
      : view.leafId;
  const nextPendingLeafId = resolvesPendingLeaf ? null : view.pendingLeafId;
  const suppliesToolInput =
    (entry.type === "custom" && entry.customType === TOOL_INPUT_ENTRY_TYPE) ||
    (entry.type === "message" &&
      entry.message.role === "assistant" &&
      entry.message.content.some((block) => block.type === "toolCall"));
  // 先回填当前分支已到达的输入，其他尚未有正文的调用继续保留其实时进度。
  const refreshToolInputs =
    pendingSnapshotBodyIds.length === 0 &&
    suppliesToolInput &&
    buildSessionBranch(next.entries, nextLeafId).some(({ id }) => id === entry.id);
  return {
    ...next,
    leafId: nextLeafId,
    pendingLeafId: nextPendingLeafId,
    pendingSnapshotBodyIds,
    hasHydratedSnapshot,
    ...(resolvesPendingLeaf || refreshToolInputs
      ? {
          tools: {
            ...(resolvesPendingLeaf ? {} : next.tools),
            ...collectEntryTools(
              sessionId,
              next.entries,
              nextLeafId,
              pendingCallIds(next),
              next.tools,
              next.toolInvocations,
            ),
          },
        }
      : {}),
  };
}

function pendingCallIds(view: SessionView): string[] {
  return Object.values(view.tools)
    .filter((tool) => tool.status === "running" || tool.status === "pending")
    .map((tool) => tool.toolCallId);
}
