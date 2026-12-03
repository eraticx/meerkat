import {
  runtimeCursorSchema,
  sessionNotificationPageSchema,
  type SessionNotificationPage,
} from "@meerkat/protocol";

import { request } from "./connection.js";

/**
 * 增量读取所有可见会话的回复完成及等待作答通知，不加载对话内容。
 * @param afterId - 上次确认的记录水位；省略时仅建立基线。
 * @param signal - 可选取消信号。
 * @returns 有界通知页及下次读取水位；失败时抛出 API 或协议校验错误。
 */
export async function listSessionNotifications(
  afterId?: string,
  signal?: AbortSignal,
): Promise<SessionNotificationPage> {
  const query = new URLSearchParams();
  if (afterId !== undefined) query.set("afterId", runtimeCursorSchema.parse(afterId));
  const suffix = query.toString();
  const response = await request(
    `/api/sessions/notifications${suffix ? `?${suffix}` : ""}`,
    signal ? { signal } : undefined,
  );
  return sessionNotificationPageSchema.parse(await response.json());
}
