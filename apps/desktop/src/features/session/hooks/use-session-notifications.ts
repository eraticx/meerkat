import { useCallback, useEffect, useRef } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { SessionNotificationPage } from "@meerkat/protocol";

import { useSessionNotificationStore } from "@/features/session/state/session-notification-store";
import { useSessionStore } from "@/features/session/state/session-store";
import { t } from "@/lib/i18n";

/** 按可见会话消费概览通知页；仅窗口失焦或隐藏时发送系统通知，并同步本机角标。 */
export function useSessionNotifications(
  isChatActive: boolean,
): (page: SessionNotificationPage) => void {
  const selectedSessionId = useSessionStore((state) => state.selectedSessionId);
  const unreadCount = useSessionNotificationStore((state) =>
    Object.values(state.unreadCounts).reduce((total, count) => total + count, 0),
  );
  const isAppActive = useRef(false);
  const visibleSessionId = useRef<string | null>(null);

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
      // 离开时确认查看截止时间，避免补发通知把刚看过的回复重新标成未读。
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

  const receive = useCallback((page: SessionNotificationPage) => {
    const notifications = useSessionNotificationStore
      .getState()
      .receive(page, visibleSessionId.current);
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
  }, []);

  useEffect(() => {
    if (!isTauri() || !navigator.userAgent.includes("Macintosh")) return;
    void getCurrentWindow()
      .setBadgeCount(unreadCount || undefined)
      .catch(() => undefined);
  }, [unreadCount]);
  return receive;
}
