import {
  runtimeCursorSchema,
  sessionNotificationPageSchema,
  type SessionNotificationPage,
} from "@meerkat/protocol";

import { rowInteger, rowNullableText, rowText, rowTime, type RuntimeRow } from "./runtime-sql.js";
import type { SessionRuntimeStorage } from "./runtime-storage.js";

const PAGE_SIZE = 100;

/**
 * 从已有回复完成及提问记录增量读取通知，不恢复 Host 或读取消息正文。
 * @param storage - 已打开的会话存储，仅使用只读查询。
 * @param afterId - 上次扫描水位；省略或超过当前水位时只建立基线。
 * @returns 按记录 ID 排序的有界通知页；排除归档范围及已回答、取消或停止的提问。
 */
export function readSessionNotifications(
  storage: SessionRuntimeStorage,
  afterId?: string,
): SessionNotificationPage {
  const after = afterId === undefined ? null : BigInt(runtimeCursorSchema.parse(afterId));
  return storage.readView(() => {
    const latest = storage.sql.get("SELECT id FROM run_event ORDER BY id DESC LIMIT 1");
    const watermark = latest ? rowInteger(latest, "id") : 0n;
    if (after === null || after > watermark)
      return { notifications: [], cursor: watermark.toString(), hasMore: false };

    const rows = storage.sql
      .statement(
        `SELECT event.id, event.type, event.session_id, event.created_at, session.title
         FROM run_event AS event
         JOIN session ON session.session_id = event.session_id
         LEFT JOIN project ON project.id = session.project_id
         WHERE event.id > ? AND event.id <= ?
           AND event.type IN ('run.completed', 'question.requested')
           AND session.archived = 0 AND coalesce(project.archived, 0) = 0
           AND (event.type = 'run.completed' OR (
             EXISTS (
               SELECT 1 FROM tool_invocation AS invocation
               JOIN run ON run.session_id = invocation.session_id AND run.id = invocation.run_id
               WHERE invocation.session_id = event.session_id AND invocation.id = event.tool_invocation_id
                 AND invocation.status = 'waiting_input' AND invocation.finished_at IS NULL
                 AND run.status IN ('running', 'waiting_approval', 'waiting_input')
             )
             AND event.id = (
               SELECT question.id FROM run_event AS question
               WHERE question.session_id = event.session_id
                 AND question.tool_invocation_id = event.tool_invocation_id
                 AND question.type IN ('question.requested', 'question.resolved', 'question.cancelled')
               ORDER BY question.id DESC LIMIT 1
             )
           ))
         ORDER BY event.id LIMIT ?`,
      )
      .all(after, watermark, PAGE_SIZE + 1) as RuntimeRow[];
    const notifications = rows.slice(0, PAGE_SIZE).map((row) => ({
      id: rowInteger(row, "id").toString(),
      type: rowText(row, "type"),
      sessionId: rowText(row, "session_id"),
      sessionName: rowNullableText(row, "title"),
      createdAt: rowTime(row, "created_at"),
    }));
    const hasMore = rows.length > PAGE_SIZE;
    return sessionNotificationPageSchema.parse({
      notifications,
      cursor: hasMore ? notifications.at(-1)?.id : watermark.toString(),
      hasMore,
    });
  });
}
