import { sessionTaskGroupPageSchema, sessionTaskGroupResponseSchema } from "@meerkat/protocol";
import { request } from "./connection.js";

/** 直接查询会话任务表；游标只用于原会话及分支，失效时调用方重新加载。 */
export async function getSessionTaskGroupPage(
  sessionId: string,
  cursor?: string,
  signal?: AbortSignal,
) {
  const suffix = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  const response = await request(
    `/api/sessions/${encodeURIComponent(sessionId)}/task-groups${suffix}`,
    signal ? { signal } : undefined,
  );
  const page = sessionTaskGroupPageSchema.parse(await response.json());
  if (page.sessionId !== sessionId || (cursor !== undefined && page.nextCursor === cursor))
    throw new Error("Task page has an invalid scope or repeated cursor.");
  return page;
}

/** 按业务 groupId 获取完整任务；不接受内部自增 ID，支持取消过期请求。 */
export async function getSessionTaskGroup(
  sessionId: string,
  groupId: string,
  signal?: AbortSignal,
) {
  const response = await request(
    `/api/sessions/${encodeURIComponent(sessionId)}/task-groups/${encodeURIComponent(groupId)}`,
    signal ? { signal } : undefined,
  );
  const group = sessionTaskGroupResponseSchema.parse(await response.json()).taskGroup;
  if (group.sessionId !== sessionId || group.groupId !== groupId)
    throw new Error("Task group has an invalid identity.");
  return group;
}
