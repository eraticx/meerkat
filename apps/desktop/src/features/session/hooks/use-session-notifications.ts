import { useEffect, useRef } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { listSessionNotifications } from "@meerkat/local-client";
import type { Project, Session } from "@meerkat/protocol";

import { useSessionNotificationStore } from "@/features/session/state/session-notification-store";
import { useSessionStore } from "@/features/session/state/session-store";
import { t } from "@/lib/i18n";

const NOTIFICATION_INTERVAL_MS = 2_000;

interface SessionNotificationsOptions {
  readonly isChatActive: boolean;
  readonly isLoading: boolean;
  readonly sessions: readonly Session[];
  readonly projects: readonly Project[];
}

/**
 * 全局跟踪回复完成及等待作答，即使切换到设置、其他会话或隐藏窗口也继续读取。
 * 当前可见会话自动已读，其余会话累计未读；仅应用失焦或隐藏时发送系统通知。macOS 同步 Dock 数字。
 * @param options - 聊天路由状态和已加载的导航列表；加载期间保留本机标记。
 */
export function useSessionNotifications({
  isChatActive,
  isLoading,
  sessions,
  projects,
}: SessionNotificationsOptions): void {
  const selectedSessionId = useSessionStore((state) => state.selectedSessionId);
  const unreadCount = useSessionNotificationStore((state) =>
    Object.values(state.unreadCounts).reduce((total, count) => total + count, 0),
  );
  const isAppActive = useRef(false);
  const visibleSessionId = useRef<string | null>(null);
  const availableSessionIds = useRef<ReadonlySet<string> | null>(null);

  useEffect(() => {
    if (isLoading) return;
    const archivedProjects = new Set(
      projects.filter((project) => project.archived).map(({ id }) => id),
    );
    const ids = new Set(
      sessions
        .filter(
          (session) =>
            !session.archived &&
            (session.projectId === null || !archivedProjects.has(session.projectId)),
        )
        .map(({ sessionId }) => sessionId),
    );
    availableSessionIds.current = ids;
    useSessionNotificationStore.getState().retainSessions(ids);
  }, [isLoading, sessions, projects]);

  useEffect(() => {
    let focused = document.hasFocus();
    let focusRevision = 0;
    let disposed = false;
    let stopListening: (() => void) | undefined;
    const syncVisibleSession = () => {
      if (disposed) return;
      isAppActive.current = focused && document.visibilityState === "visible";
      const next = isChatActive && isAppActive.current ? selectedSessionId : null;
      const previous = visibleSessionId.current;
      const { markRead } = useSessionNotificationStore.getState();
      // 离开时确认查看截止时间，避免延迟轮询把刚看过的回复重新标成未读。
      if (previous && previous !== next) markRead(previous);
      visibleSessionId.current = next;
      if (next) markRead(next);
    };
    const updateFocus = (value: boolean) => {
      focusRevision += 1;
      focused = value;
      syncVisibleSession();
    };
    const onFocus = () => updateFocus(true);
    const onBlur = () => updateFocus(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", syncVisibleSession);
    syncVisibleSession();

    if (isTauri()) {
      const nativeWindow = getCurrentWindow();
      void nativeWindow
        .onFocusChanged(({ payload }) => updateFocus(payload))
        .then((unlisten) => {
          if (disposed) unlisten();
          else stopListening = unlisten;
        })
        .catch(() => undefined);
      void nativeWindow
        .isFocused()
        .then((value) => {
          if (!disposed && focusRevision === 0) updateFocus(value);
        })
        .catch(() => undefined);
    }

    return () => {
      disposed = true;
      stopListening?.();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", syncVisibleSession);
      if (visibleSessionId.current)
        useSessionNotificationStore.getState().markRead(visibleSessionId.current);
      visibleSessionId.current = null;
      isAppActive.current = false;
    };
  }, [isChatActive, selectedSessionId]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const refresh = async (): Promise<void> => {
      let delay = NOTIFICATION_INTERVAL_MS;
      try {
        const store = useSessionNotificationStore.getState();
        const page = await listSessionNotifications(store.cursor ?? undefined, controller.signal);
        if (controller.signal.aborted) return;
        const ids = availableSessionIds.current;
        const notifications = useSessionNotificationStore.getState().receive(
          {
            ...page,
            notifications: page.notifications.filter(
              ({ sessionId }) => ids === null || ids.has(sessionId),
            ),
          },
          visibleSessionId.current,
        );
        // 前台使用其他会话或设置页时只保留未读，不弹系统通知。
        // 补读积压时，同一会话每页仅弹一次系统提醒；未读数仍逐条累计。
        if (isTauri() && !isAppActive.current) {
          const latest = new Map(
            notifications.map((notification) => [notification.sessionId, notification]),
          );
          for (const notification of latest.values())
            void invoke("send_system_notification", {
              title: "Meerkat",
              body: `${notification.sessionName ?? t("未命名会话")}：${t(notification.type === "question.requested" ? "等待回答" : "回复已完成")}`,
            }).catch(() => undefined);
        }
        if (page.hasMore) delay = 0;
      } catch {
        // 后端暂不可用时保留水位和未读，下次继续；通知失败不影响会话。
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(() => void refresh(), delay);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!isTauri() || !navigator.userAgent.includes("Macintosh")) return;
    void getCurrentWindow()
      .setBadgeCount(unreadCount || undefined)
      .catch(() => undefined);
  }, [unreadCount]);
}
