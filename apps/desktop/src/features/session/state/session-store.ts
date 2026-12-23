import { buildSessionBranch, collectEntryTools, type SessionToolView } from "./session-entry-state";
export { buildSessionBranch } from "./session-entry-state";
export type { SessionToolView } from "./session-entry-state";
import { create } from "zustand";
import { emptyView, overviewActions, projectOverview } from "./session-overview-state";
import {
  applyExtensionUi,
  questionnaireDraftFor,
  type SessionQuestionnaireDraft,
  type SessionUiState,
} from "./session-ui-state";
export type {
  SessionExtensionNotice,
  SessionExtensionWidget,
  SessionQuestionnaireDraft,
} from "./session-ui-state";
import {
  sessionPlanState,
  withPlanExecution,
  withSessionPlan,
  type SessionPlanState,
} from "@/features/session/lib/session-plan-execution";
import { mergeImageRequests } from "@/features/image-generation/state/session-image-state";

import type {
  PiAgentSessionEvent,
  PiAssistantMessage,
  PiExtensionError,
  PiSessionEntry,
  QueuedSessionMessage,
  Session,
  SessionMode,
  SessionPlan,
  SessionPerformance,
  SessionHistory,
  SessionOverview,
  SessionTaskGroup,
  LeadingContinuation,
  ImageRequestState,
  RunHandle,
} from "@meerkat/protocol";
import type { SessionDisplayFrame } from "./session-display-frame";
import {
  reduceRuntimeView,
  toolsFromSessionState,
  viewFromSnapshot,
  type SessionRuntimeViewState,
} from "./session-runtime-view";
import {
  dropUnknownSessionViews,
  MAX_RETAINED_SESSION_VIEWS,
  pruneSessionViews,
  touchRecentViews,
} from "./session-view-retention";
export { MAX_RETAINED_SESSION_VIEWS };

export interface SessionView extends SessionUiState, SessionRuntimeViewState, SessionPlanState {
  /** 后台有新内容或离开时尚未收尾；前台快照及完整预取会清除此标记。 */
  readonly historyStale?: boolean;
  /** 是否已收到历史快照；概览创建的空视图不代表对话已加载。 */
  readonly hasSnapshot: boolean;
  /** Product request states include no-tool outcomes, independent of assistant prose. */
  readonly imageRequests: readonly ImageRequestState[];
  readonly entries: readonly PiSessionEntry[];
  /** 当前任务组直接来自后端任务表，与消息分页和旧工具结果无关。 */
  readonly currentTaskGroup: SessionTaskGroup | null;
  readonly historyCursor: string | null;
  /** Leaf captured with the history cursor; live appends do not change this pagination scope. */
  readonly historyLeafId: string | null;
  /** First identity of the last history page; exact tool-body fetches may load older entries independently. */
  readonly historyEntryId: string | null;
  /** 只在接受更早历史页时递增；快照替换不应触发滚动前插保位。 */
  readonly historyPrependVersion: number;
  readonly leadingContinuation: LeadingContinuation | null;
  readonly leafId: string | null;
  readonly streamingMessage: PiAssistantMessage | null;
  /** Persisted timing averages from successful streamed model calls in this Session. */
  readonly performance: SessionPerformance | null;
  /** 后端基于完整当前分支计算，排除首次成功模型调用的累计缓存命中率。 */
  readonly cacheHitPercentage: number | null;
  /** 后端从完整当前分支恢复的工作模式。 */
  readonly mode: SessionMode;
  readonly steering: readonly QueuedSessionMessage[];
  readonly followUp: readonly QueuedSessionMessage[];
  readonly tools: Readonly<Record<string, SessionToolView>>;
  readonly titleGenerationError: string | null;
  readonly extensionErrors: readonly PiExtensionError[];
  readonly isActive: boolean;
  readonly isConnected: boolean;
}

/** 桌面会话列表、可回收的显示视图及对应变更入口。 */
export interface SessionState {
  sessions: Session[];
  selectedSessionId: string | null;
  views: Readonly<Record<string, SessionView>>;
  /** 按最近访问顺序排列的会话 ID（最新在前），用于淘汰非活跃完整视图。 */
  recentViewIds: readonly string[];
  setSessions: (sessions: Session[]) => void;
  prependHistory: (sessionId: string, cursor: string, page: SessionHistory) => void;
  upsertSession: (session: Session) => void;
  removeSession: (sessionId: string) => void;
  selectSession: (sessionId: string | null) => void;
  setConnected: (sessionId: string, connected: boolean) => void;
  setActive: (sessionId: string, active: boolean) => void;
  /** Remembers the accepted Run without overwriting newer live control state. */
  rememberAcceptedRun: (sessionId: string, run: RunHandle | null) => void;
  /** HTTP 已确认接受时立即记录版本；后续权威快照恢复当前分支状态。 */
  acceptPlanExecution: (sessionId: string, planId: string, revision: string) => void;
  /** Remembers bounded metadata from an explicitly opened or saved document; never stores Markdown here. */
  rememberPlan: (sessionId: string, plan: SessionPlan) => void;
  /** 独立于 HTTP 列表的概览；迟到的初始化结果复用最新名称和忙闲状态。 */
  overview: ReadonlyMap<string, SessionOverview>;
  setOverview: (overview: ReadonlyMap<string, SessionOverview>) => void;
  /** 标记后台完成；仅更新仍在缓存中的视图。 */
  markHistoryStale: (sessionId: string) => void;
  /** 仅在仍持有请求开始时的同一后台视图时，原子接收完整历史首页。 */
  applyPrefetchedHistory: (sessionId: string, expected: SessionView, page: SessionHistory) => void;
  clearExtensionNotice: (sessionId: string, requestId: string) => void;
  clearTitleGenerationError: (sessionId: string) => void;
  clearExtensionErrors: (sessionId: string) => void;
  /** 收到提交成功或失效响应时移除对应交互；不会清除后续新请求。 */
  completeUiRequest: (sessionId: string, requestId: string) => void;
  /** 仅更新当前问答的草稿；请求已完成或已替换时忽略旧回调。 */
  updateQuestionnaireDraft: (
    sessionId: string,
    requestId: string,
    update: Partial<Pick<SessionQuestionnaireDraft, "currentIndex" | "answers">>,
  ) => void;
  applyFrame: (sessionId: string, frame: SessionDisplayFrame) => void;
  /** Applies ordered stream frames in one Zustand state publication. */
  applyFrames: (sessionId: string, frames: readonly SessionDisplayFrame[]) => void;
}

/** Pi-native Session state; durable content is always replaced from Backend snapshots. */
export const useSessionStore = create<SessionState>()((set) => ({
  sessions: [],
  overview: new Map(),
  selectedSessionId: null,
  views: {},
  recentViewIds: [],
  setSessions: (sessions) =>
    set((state) => {
      const knownIds = new Set(sessions.map(({ sessionId }) => sessionId));
      const recentViewIds = state.recentViewIds.filter((id) => knownIds.has(id));
      const knownViews = dropUnknownSessionViews(state.views, knownIds, state.selectedSessionId);
      const views = pruneSessionViews(
        knownViews,
        recentViewIds,
        state.selectedSessionId,
        emptyView,
      );
      return { ...projectOverview(sessions, views, state.overview), recentViewIds };
    }),
  prependHistory: (sessionId, cursor, page) =>
    set((state) => {
      const view = state.views[sessionId];
      if (!view || view.historyCursor !== cursor) return state;
      const branch = buildSessionBranch(view.entries, view.leafId);
      const boundary = view.entries.find((entry) => entry.id === view.historyEntryId);
      const first = page.entries[0];
      if (
        !first ||
        page.nextCursor === cursor ||
        !page.leafId ||
        page.leafId !== view.historyLeafId ||
        !branch.some(({ id }) => id === page.leafId) ||
        page.entries.at(-1)?.id !== boundary?.parentId
      )
        return state;
      const existing = new Set(view.entries.map(({ id }) => id));
      const entries = [...page.entries.filter(({ id }) => !existing.has(id)), ...view.entries];
      return {
        views: {
          ...state.views,
          [sessionId]: {
            ...view,
            historyCursor: page.nextCursor,
            historyEntryId: first.id,
            historyPrependVersion: view.historyPrependVersion + 1,
            leadingContinuation: page.leadingContinuation,
            entries,
            imageRequests: mergeImageRequests(view.imageRequests, page.imageRequests ?? []),
            tools: {
              ...view.tools,
              ...collectEntryTools(
                sessionId,
                entries,
                view.leafId,
                [],
                view.tools,
                view.toolInvocations,
              ),
              ...Object.fromEntries(
                Object.entries(view.tools).filter(([, tool]) => tool.status === "running"),
              ),
            },
          },
        },
      };
    }),
  upsertSession: (session) =>
    set((state) => ({ sessions: replaceSession(state.sessions, session) })),
  rememberPlan: (sessionId, plan) =>
    set((state) => {
      const view = state.views[sessionId];
      if (!view) return state;
      const next = withSessionPlan(view, plan);
      return next === view ? state : { views: { ...state.views, [sessionId]: next } };
    }),
  removeSession: (sessionId) =>
    set((state) => {
      const views = Object.fromEntries(
        Object.entries(state.views).filter(([viewSessionId]) => viewSessionId !== sessionId),
      );
      const recentViewIds = state.recentViewIds.filter((id) => id !== sessionId);
      const sessions = state.sessions.filter((session) => session.sessionId !== sessionId);
      const selectedSessionId =
        state.selectedSessionId === sessionId
          ? (sessions[0]?.sessionId ?? null)
          : state.selectedSessionId;
      const nextRecent = touchRecentViews(recentViewIds, selectedSessionId);
      return {
        sessions,
        views: pruneSessionViews(views, nextRecent, selectedSessionId, emptyView),
        recentViewIds: nextRecent,
        selectedSessionId,
      };
    }),
  selectSession: (selectedSessionId) =>
    set((state) => {
      const recentViewIds = touchRecentViews(state.recentViewIds, selectedSessionId);
      const views = pruneSessionViews(state.views, recentViewIds, selectedSessionId, emptyView);
      return { selectedSessionId, recentViewIds, views };
    }),
  setConnected: (sessionId, isConnected) =>
    set((state) => {
      const previous = state.views[sessionId];
      if (!previous && !isConnected) return state;
      const view = previous ?? emptyView();
      const updated: Record<string, SessionView> = {
        ...state.views,
        [sessionId]: {
          ...view,
          isConnected,
          historyStale: Boolean(
            view.historyStale ||
            (!isConnected &&
              view.hasSnapshot &&
              (view.isActive ||
                view.streamingMessage ||
                view.pendingBodyIds.length ||
                view.pendingLeafId)),
          ),
        },
      };
      const recentViewIds = isConnected
        ? touchRecentViews(state.recentViewIds, sessionId)
        : state.recentViewIds;
      const views = isConnected
        ? updated
        : pruneSessionViews(updated, recentViewIds, state.selectedSessionId, emptyView);
      return { ...projectOverview(state.sessions, views, state.overview), recentViewIds };
    }),
  setActive: (sessionId, isActive) =>
    set((state) => ({
      views: {
        ...state.views,
        [sessionId]: { ...(state.views[sessionId] ?? emptyView()), isActive },
      },
    })),
  rememberAcceptedRun: (sessionId, run) => {
    if (!run || run.sessionId !== sessionId) return;
    set((state) => ({
      views: {
        ...state.views,
        [sessionId]: { ...(state.views[sessionId] ?? emptyView()), acceptedRun: run },
      },
    }));
  },
  ...overviewActions(set),
  clearExtensionNotice: (sessionId, requestId) =>
    set((state) => {
      const view = state.views[sessionId];
      if (!view) return state;
      return {
        views: {
          ...state.views,
          [sessionId]: {
            ...view,
            extensionNotices: view.extensionNotices.filter(({ id }) => id !== requestId),
          },
        },
      };
    }),
  clearTitleGenerationError: (sessionId) =>
    set((state) => {
      const view = state.views[sessionId];
      if (!view || !view.titleGenerationError) return state;
      return {
        views: {
          ...state.views,
          [sessionId]: {
            ...view,
            titleGenerationError: null,
          },
        },
      };
    }),
  clearExtensionErrors: (sessionId) =>
    set((state) => {
      const view = state.views[sessionId];
      if (!view || view.extensionErrors.length === 0) return state;
      return {
        views: {
          ...state.views,
          [sessionId]: {
            ...view,
            extensionErrors: [],
          },
        },
      };
    }),
  completeUiRequest: (sessionId, requestId) =>
    set((state) => {
      const view = state.views[sessionId];
      if (view?.pendingUiRequest?.id !== requestId) return state;
      return {
        views: {
          ...state.views,
          [sessionId]: { ...view, pendingUiRequest: null, questionnaireDraft: null },
        },
      };
    }),
  updateQuestionnaireDraft: (sessionId, requestId, update) =>
    set((state) => {
      const view = state.views[sessionId];
      if (
        view?.pendingUiRequest?.method !== "questionnaire" ||
        view.pendingUiRequest.id !== requestId ||
        !view.questionnaireDraft
      )
        return state;
      return {
        views: {
          ...state.views,
          [sessionId]: { ...view, questionnaireDraft: { ...view.questionnaireDraft, ...update } },
        },
      };
    }),
  acceptPlanExecution: (sessionId, planId, revision) =>
    set((state) => {
      const view = state.views[sessionId];
      const next = view && withPlanExecution(view, { version: 1, planId, revision });
      return !next || next === view ? state : { views: { ...state.views, [sessionId]: next } };
    }),
  applyFrame: (sessionId, frame) => set((state) => reduceSessionFrames(state, sessionId, [frame])),
  applyFrames: (sessionId, frames) => set((state) => reduceSessionFrames(state, sessionId, frames)),
}));

/** Applies ordered stream frames while publishing at most one Zustand state change. */
function reduceSessionFrames(
  state: SessionState,
  sessionId: string,
  frames: readonly SessionDisplayFrame[],
): SessionState | Pick<SessionState, "sessions" | "views" | "recentViewIds"> {
  let sessions = state.sessions;
  let views = state.views;
  let recentViewIds = state.recentViewIds;
  let didSnapshot = false;
  for (const frame of frames) {
    if (
      frame.event === "runtime_control" ||
      frame.event === "runtime_invocations" ||
      frame.event === "runtime_tool" ||
      frame.event === "runtime_body_queue" ||
      frame.event === "runtime_draft" ||
      frame.event === "runtime_entry"
    ) {
      views = {
        ...views,
        [sessionId]: reduceRuntimeView(views[sessionId] ?? emptyView(), frame, sessionId),
      };
      continue;
    }
    if (frame.event === "snapshot") {
      const snapshot = frame.data;
      sessions = replaceSession(sessions, snapshot.session);
      views = {
        ...views,
        [sessionId]: viewFromSnapshot(snapshot, views[sessionId]),
      };
      recentViewIds = touchRecentViews(recentViewIds, sessionId);
      didSnapshot = true;
      continue;
    }
    const current = views[sessionId] ?? emptyView();
    if (frame.event === "performance") {
      views = { ...views, [sessionId]: { ...current, performance: frame.data } };
      continue;
    }
    if (frame.event === "queue") {
      views = { ...views, [sessionId]: { ...current, ...frame.data } };
      continue;
    }
    if (frame.event === "state") {
      const snapshot = frame.data;
      const draftPending = snapshot.isStreaming || current.pendingBodyIds.length > 0;
      // 状态可先于正文到达；保留当前显示，并记住目标，避免乱序补载后分支停在旧回复。
      const leafLoaded =
        snapshot.leafId === null || current.entries.some(({ id }) => id === snapshot.leafId);
      sessions = replaceSession(sessions, snapshot.session);
      views = {
        ...views,
        [sessionId]: {
          ...current,
          activeRun: snapshot.activeRun ?? null,
          currentTaskGroup: snapshot.currentTaskGroup,
          imageRequests: mergeImageRequests(current.imageRequests, snapshot.imageRequests ?? []),
          ...sessionPlanState(snapshot, current),
          leafId: leafLoaded ? snapshot.leafId : current.leafId,
          pendingLeafId: leafLoaded ? null : snapshot.leafId,
          streamingMessage:
            snapshot.streamingMessage ?? (draftPending ? current.streamingMessage : null),
          performance: snapshot.performance ?? current.performance,
          cacheHitPercentage: snapshot.cacheHitPercentage ?? null,
          mode: snapshot.mode ?? "normal",
          steering: snapshot.steering,
          followUp: snapshot.followUp,
          pendingUiRequest: snapshot.pendingUiRequest,
          questionnaireDraft: questionnaireDraftFor(
            snapshot.pendingUiRequest,
            current.questionnaireDraft,
          ),
          titleGenerationError: snapshot.titleGenerationError,
          tools: toolsFromSessionState(current, snapshot),
          isActive:
            snapshot.isStreaming ||
            snapshot.isCompacting ||
            snapshot.pendingToolCallIds.length > 0 ||
            snapshot.pendingUiRequest !== null,
        },
      };
      continue;
    }
    const next =
      frame.event === "pi"
        ? applyPiEvent(current, frame.data)
        : frame.event === "extension_ui"
          ? applyExtensionUi(current, frame.data)
          : {
              ...current,
              extensionErrors: [...current.extensionErrors.slice(-19), frame.data],
            };
    if (next !== current) views = { ...views, [sessionId]: next };
  }
  if (didSnapshot) {
    views = pruneSessionViews(views, recentViewIds, state.selectedSessionId, emptyView);
  }
  return sessions === state.sessions &&
    views === state.views &&
    recentViewIds === state.recentViewIds
    ? state
    : { sessions, views, recentViewIds };
}

/** Reduces live calls, measuring waiting locally and keeping Pi's final execution duration. */
function applyPiEvent(view: SessionView, event: PiAgentSessionEvent): SessionView {
  switch (event.type) {
    case "agent_start":
    case "compaction_start":
      return { ...view, isActive: true };
    case "agent_settled":
      return { ...view, isActive: false, streamingMessage: null };
    case "compaction_end":
      return { ...view, isActive: view.isActive || event.willRetry };
    default:
      return view;
  }
}

/** 已有会话原位更新；新建或改变项目归属时移到目标分组顶部。 */
function replaceSession(sessions: readonly Session[], session: Session): Session[] {
  const index = sessions.findIndex(({ sessionId }) => sessionId === session.sessionId);
  if (index < 0 || sessions[index]?.projectId !== session.projectId) {
    return [session, ...sessions.filter(({ sessionId }) => sessionId !== session.sessionId)];
  }
  const next = [...sessions];
  next[index] = session;
  return next;
}
