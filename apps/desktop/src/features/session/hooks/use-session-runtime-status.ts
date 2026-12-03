import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { listActiveSessionIds, listSessions } from "@meerkat/local-client";
import { useSessionStore } from "@/features/session/state/session-store";

const RUNTIME_STATUS_INTERVAL_MS = 2_000;

/**
 * 聊天工作区激活时立即同步并每两秒刷新后台会话状态和名称。
 * 轮询批次串行执行；离开工作区时取消请求和定时器，当前连接的会话仍由事件流更新。
 * @param isActive - 当前是否处于聊天工作区。
 * @returns 由实时事件和后台状态同步共同维护的运行中会话 ID。
 */
export function useSessionRuntimeStatus(isActive: boolean): ReadonlySet<string> {
  const syncActiveSessions = useSessionStore((state) => state.syncActiveSessions);
  const syncSessionNames = useSessionStore((state) => state.syncSessionNames);
  const activeSessionIds = useSessionStore(
    useShallow((state) =>
      Object.keys(state.views).filter((sessionId) => state.views[sessionId]?.isActive),
    ),
  );

  useEffect(() => {
    if (!isActive) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async (): Promise<void> => {
      if (pending) return;
      pending = true;
      const previousSessions = useSessionStore.getState().sessions;
      try {
        const [status, sessions] = await Promise.allSettled([
          listActiveSessionIds(controller.signal),
          listSessions(controller.signal),
        ]);
        if (controller.signal.aborted) return;
        // 两项探测独立更新；失败时保留上次结果，不误判执行结束或清空名称。
        if (status.status === "fulfilled") syncActiveSessions(status.value);
        if (sessions.status === "fulfilled") syncSessionNames(sessions.value, previousSessions);
      } finally {
        pending = false;
      }
    };

    void refresh();
    const timer = window.setInterval(() => void refresh(), RUNTIME_STATUS_INTERVAL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [isActive, syncActiveSessions, syncSessionNames]);

  return useMemo(() => new Set(activeSessionIds), [activeSessionIds]);
}
