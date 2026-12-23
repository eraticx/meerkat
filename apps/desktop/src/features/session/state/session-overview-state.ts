import type { StoreApi } from "zustand";
import { collectEntryTools, mergeSnapshotHistory } from "./session-entry-state";
import { createRuntimeViewState } from "./session-runtime-view";
import type { Session } from "@meerkat/protocol";
import type { SessionState, SessionView } from "./session-store";

/** 创建尚无历史的视图，概览只需在忙闲状态变化时分配它。 */
export const emptyView = (): SessionView => ({
  ...createRuntimeViewState(),
  hasSnapshot: false,
  plans: [],
  planPage: null,
  currentPlanId: null,
  planExecutions: [],
  imageRequests: [],
  entries: [],
  currentTaskGroup: null,
  historyCursor: null,
  historyLeafId: null,
  historyEntryId: null,
  historyPrependVersion: 0,
  leadingContinuation: null,
  leafId: null,
  streamingMessage: null,
  performance: null,
  cacheHitPercentage: null,
  mode: "normal",
  steering: [],
  followUp: [],
  tools: {},
  pendingUiRequest: null,
  questionnaireDraft: null,
  titleGenerationError: null,
  extensionErrors: [],
  extensionNotices: [],
  extensionStatuses: {},
  extensionWidgets: {},
  extensionTitle: null,
  isActive: false,
  isConnected: false,
});

/** 只把导航投影合并到已知会话；HTTP 列表仍负责顺序和归属，已连接视图由详情流接管。 */
export function projectOverview(
  sessions: Session[],
  views: SessionState["views"],
  overview: SessionState["overview"],
) {
  let changedViews: Record<string, SessionView> | undefined;
  let changedSessions: Session[] | undefined;
  for (const [index, session] of sessions.entries()) {
    const id = session.sessionId;
    const summary = overview.get(id);
    const view = views[id];
    if (!summary || view?.isConnected) continue;
    if ((view?.isActive ?? false) !== summary.isActive) {
      changedViews ??= { ...views };
      changedViews[id] = { ...(view ?? emptyView()), isActive: summary.isActive };
    }
    if (session.name !== summary.name) {
      changedSessions ??= [...sessions];
      changedSessions[index] = { ...session, name: summary.name };
    }
  }
  return { sessions: changedSessions ?? sessions, views: changedViews ?? views };
}

/** 将概览和已验证的历史应用到已存在的会话，保留详情流的控制状态和选中顺序。 */
export function overviewActions(
  set: StoreApi<SessionState>["setState"],
): Pick<SessionState, "setOverview" | "markHistoryStale" | "applyPrefetchedHistory"> {
  return {
    setOverview: (overview) =>
      set((state) => ({ overview, ...projectOverview(state.sessions, state.views, overview) })),
    markHistoryStale: (sessionId) =>
      set((state) => {
        const view = state.views[sessionId];
        if (!view?.hasSnapshot || view.historyStale || state.selectedSessionId === sessionId)
          return state;
        return { views: { ...state.views, [sessionId]: { ...view, historyStale: true } } };
      }),
    applyPrefetchedHistory: (sessionId, expected, page) =>
      set((state) => {
        const view = state.views[sessionId];
        const summary = state.overview.get(sessionId);
        if (
          !summary ||
          summary.archived ||
          summary.isActive ||
          !view?.hasSnapshot ||
          view !== expected ||
          view.isActive ||
          view.isConnected ||
          state.selectedSessionId === sessionId ||
          !state.recentViewIds.includes(sessionId) ||
          !state.sessions.some((session) => session.sessionId === sessionId && !session.archived)
        )
          return state;
        const merged = mergeSnapshotHistory({ ...page, historyCursor: page.nextCursor }, view);
        if (merged.pendingSnapshotBodyIds.length || !merged.leafId || merged.leafId !== page.leafId)
          return state;
        // 不应用普通 snapshot，避免伪造连接、更新 LRU、覆盖控制水位或编辑状态。
        const updated: SessionView = {
          ...view,
          ...merged,
          historyStale: false,
          hasHydratedSnapshot: true,
          pendingBodyIds: [],
          streamingMessage: null,
          tools: collectEntryTools(
            sessionId,
            merged.entries,
            merged.leafId,
            [],
            undefined,
            view.toolInvocations,
          ),
        };
        return { views: { ...state.views, [sessionId]: updated } };
      }),
  };
}
