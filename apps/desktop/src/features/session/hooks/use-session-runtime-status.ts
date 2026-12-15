import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { watchSessionOverview } from "@meerkat/local-client";
import type { SessionNotificationPage, SessionOverview } from "@meerkat/protocol";
import { useSessionStore } from "@/features/session/state/session-store";
import { useSessionNotificationStore } from "@/features/session/state/session-notification-store";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { SessionHistoryPrefetch } from "./runtime/session-history-prefetch";

/** 用完整基线清除删除、归档及项目归档的未读；分批传输中不提前清理。 */
function retainNotifications(overview: ReadonlyMap<string, SessionOverview>): void {
  const ids = new Set<string>();
  for (const session of overview.values()) if (!session.archived) ids.add(session.sessionId);
  useSessionNotificationStore.getState().retainSessions(ids);
}

/**
 * 应用级概览订阅，切换路由或选中会话不重连。返回详情流和概览共同维护的运行中会话 ID。
 * @param receive - 同步确认通知页及未读，不等待历史预取。
 * @param setError - 仅报告不可恢复的流错误；网络中断由客户端退避重连。
 */
export function useSessionRuntimeStatus(
  receive: (page: SessionNotificationPage) => void,
  setError: (message: string) => void,
): ReadonlySet<string> {
  const activeSessionIds = useSessionStore(
    useShallow((state) => Object.keys(state.views).filter((id) => state.views[id]?.isActive)),
  );
  useEffect(() => {
    const controller = new AbortController();
    const prefetch = new SessionHistoryPrefetch();
    let baseline = new Map<string, SessionOverview>();
    const unsubscribe = useSessionStore.subscribe((state, previous) => {
      if (
        state.overview !== previous.overview ||
        state.selectedSessionId !== previous.selectedSessionId ||
        state.sessions !== previous.sessions ||
        state.views !== previous.views
      )
        prefetch.sync(state);
    });
    const disconnect = () => {
      baseline = new Map();
      prefetch.disconnect();
    };
    const run = async () => {
      for await (const frame of watchSessionOverview({
        signal: controller.signal,
        getCursor: () => useSessionNotificationStore.getState().cursor,
        onDisconnect: disconnect,
      })) {
        if (controller.signal.aborted) return;
        const state = useSessionStore.getState();
        if (frame.event === "overview.snapshot") {
          // 首批即确认通知起点，摘要中途断线也能补回其后产生的通知。
          if (frame.data.index === 0)
            useSessionNotificationStore
              .getState()
              .receive(
                { notifications: [], cursor: frame.data.notificationCursor, hasMore: false },
                null,
              );
          for (const item of frame.data.sessions) baseline.set(item.sessionId, item);
          if (!frame.data.done) continue;
          state.setOverview(baseline);
          retainNotifications(baseline);
          baseline = new Map();
          prefetch.connected();
        } else if (frame.event === "notifications.page") {
          prefetch.receive(frame.data);
          receive(frame.data);
        } else {
          const id = frame.data.sessionId;
          const next = new Map(state.overview);
          if (frame.event === "overview.removed") {
            prefetch.invalidate(id);
            next.delete(id);
          } else {
            if (frame.data.archived || frame.data.invalidatedAt)
              prefetch.invalidate(id, frame.data.invalidatedAt);
            next.set(id, frame.data);
          }
          state.setOverview(next);
          if (frame.event === "overview.removed" || frame.data.archived) retainNotifications(next);
        }
      }
    };
    void run().catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
    });
    return () => {
      controller.abort();
      unsubscribe();
      disconnect();
    };
  }, [receive, setError]);
  return useMemo(() => new Set(activeSessionIds), [activeSessionIds]);
}
