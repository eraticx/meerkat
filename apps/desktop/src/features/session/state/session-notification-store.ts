import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { SessionNotification, SessionNotificationPage } from "@meerkat/protocol";

interface SessionNotificationState {
  cursor: string | null;
  unreadCounts: Readonly<Record<string, number>>;
  readAt: Readonly<Record<string, number>>;
  /** 原子确认通知页并累计未读，返回尚未查看且未重复消费的通知。 */
  receive: (
    page: SessionNotificationPage,
    visibleSessionId: string | null,
  ) => SessionNotification[];
  /** 点击或查看会话时清零，并记录已读时间以忽略轮询途中到达的旧通知。 */
  markRead: (sessionId: string) => void;
  /** 移除已删除、归档或所属项目归档的会话标记。 */
  retainSessions: (sessionIds: ReadonlySet<string>) => void;
}

/** 本机通知水位与未读数量跨重启保留，不存储模型正文，不改变业务数据库。 */
export const useSessionNotificationStore = create<SessionNotificationState>()(
  persist(
    (set, get) => ({
      cursor: null,
      unreadCounts: {},
      readAt: {},
      receive: (page, visibleSessionId) => {
        const state = get();
        const previous = BigInt(state.cursor ?? "0");
        const notifications = page.notifications.filter(
          (notification) =>
            BigInt(notification.id) > previous &&
            notification.sessionId !== visibleSessionId &&
            Date.parse(notification.createdAt) > (state.readAt[notification.sessionId] ?? 0),
        );
        const unreadCounts = { ...state.unreadCounts };
        for (const { sessionId } of notifications)
          unreadCounts[sessionId] = (unreadCounts[sessionId] ?? 0) + 1;
        if (page.cursor !== state.cursor || notifications.length)
          set({ cursor: page.cursor, unreadCounts });
        return notifications;
      },
      markRead: (sessionId) =>
        set((state) => ({
          unreadCounts: Object.fromEntries(
            Object.entries(state.unreadCounts).filter(([id]) => id !== sessionId),
          ),
          readAt: { ...state.readAt, [sessionId]: Date.now() },
        })),
      retainSessions: (sessionIds) =>
        set((state) => {
          const unreadCounts = Object.fromEntries(
            Object.entries(state.unreadCounts).filter(([id]) => sessionIds.has(id)),
          );
          const readAt = Object.fromEntries(
            Object.entries(state.readAt).filter(([id]) => sessionIds.has(id)),
          );
          if (
            Object.keys(unreadCounts).length === Object.keys(state.unreadCounts).length &&
            Object.keys(readAt).length === Object.keys(state.readAt).length
          )
            return state;
          return { unreadCounts, readAt };
        }),
    }),
    {
      name: "meerkat.session.notifications",
      partialize: ({ cursor, unreadCounts, readAt }) => ({ cursor, unreadCounts, readAt }),
    },
  ),
);
