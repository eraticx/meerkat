import {
  compactSessionRequestSchema,
  compactUuidSchema,
  continueSessionRequestSchema,
  continueSessionResponseSchema,
  type ContinueSessionRequest,
  type ContinueSessionResponse,
  createSessionRequestSchema,
  createSessionResponseSchema,
  setSessionModeRequestSchema,
  forkSessionRequestSchema,
  forkSessionResponseSchema,
  labelSessionEntryRequestSchema,
  listSessionTracesResponseSchema,
  sessionTraceResponseSchema,
  listSessionsResponseSchema,
  promptSessionRequestSchema,
  queueSessionMessageRequestSchema,
  type QueueSessionMessageRequest,
  reorderSessionsRequestSchema,
  type ReorderSessionsRequest,
  replaceSessionMessageRequestSchema,
  respondSessionUiRequestSchema,
  sessionEntriesResponseSchema,
  sessionRuntimeStatusResponseSchema,
  sessionSnapshotSchema,
  sessionHistorySchema,
  traceContentSchema,
  sessionTreeResponseSchema,
  setSessionModelRequestSchema,
  setSessionNameRequestSchema,
  setSessionThinkingLevelRequestSchema,
  updateSessionRequestSchema,
  type CompactSessionRequest,
  type CreateSessionRequest,
  type SetSessionModeRequest,
  type ForkSessionRequest,
  type ForkSessionResponse,
  type LabelSessionEntryRequest,
  type PiSessionEntry,
  type PromptSessionRequest,
  type ReplaceSessionMessageRequest,
  type RespondSessionUiRequest,
  type Session,
  type SessionEntriesResponse,
  type SessionSnapshot,
  type RunAcceptance,
  type SessionHistory,
  type SessionTreeResponse,
  type SetSessionModelRequest,
  type SetSessionThinkingLevelRequest,
  type UpdateSessionRequest,
} from "@meerkat/protocol";

import { request } from "./connection.js";
import { readRunAcceptance } from "./run-acceptance.js";
import {
  getReferencedSessionEntry,
  inspectSessionEntryPage,
  resolveSessionEntryPage,
} from "./session-entry-reader.js";

/** Lists the product index for every Pi Session. */
export async function listSessions(signal?: AbortSignal): Promise<Session[]> {
  const response = await request("/api/sessions", signal ? { signal } : undefined);
  return listSessionsResponseSchema.parse(await response.json()).sessions;
}

/**
 * 保存分组的完整顺序，包含归档项；列表发生变化时整次请求失败。
 * @param value - 项目归属和该分组全部会话 ID。
 * @returns 保存后的分组元数据；不会加载会话运行实例。
 * @throws {MeerkatApiError} 请求无效、分组已变化或后端不可用。
 */
export async function reorderSessions(value: ReorderSessionsRequest): Promise<Session[]> {
  const response = await jsonRequest(
    "/api/sessions/order",
    "PATCH",
    reorderSessionsRequestSchema.parse(value),
  );
  return listSessionsResponseSchema.parse(await response.json()).sessions;
}

/**
 * 读取正在运行的会话 ID，供列表同步未连接会话的状态。
 * @param signal - 可选取消信号；取消后不再重试请求。
 * @returns 当前后端中仍在运行的会话 ID，不包含历史或模型响应。
 * @throws {MeerkatApiError} 后端不可用或请求失败时抛出。
 */
export async function listActiveSessionIds(signal?: AbortSignal): Promise<string[]> {
  const response = await request("/api/sessions/runtime-status", signal ? { signal } : undefined);
  return sessionRuntimeStatusResponseSchema.parse(await response.json()).activeSessionIds;
}

/** Creates a persisted Pi Session with its initial model and thinking entries. */
export async function createSession(value: CreateSessionRequest): Promise<Session> {
  const response = await jsonRequest(
    "/api/sessions",
    "POST",
    createSessionRequestSchema.parse(value),
  );
  return createSessionResponseSchema.parse(await response.json()).session;
}

/** Loads the complete transport snapshot for one Session. */
export async function getSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionSnapshot> {
  const response = await request(sessionPath(sessionId), signal ? { signal } : undefined);
  return resolveSessionEntryPage(
    sessionId,
    sessionSnapshotSchema.parse(await response.json()),
    signal,
  );
}

/** 续写失败回复或恢复链末尝试；只发送并发令牌，不自动重发丢失的响应。 */
export async function continueSession(
  sessionId: string,
  value: ContinueSessionRequest,
): Promise<ContinueSessionResponse> {
  const response = await jsonRequest(
    `${sessionPath(sessionId)}/continue`,
    "POST",
    continueSessionRequestSchema.parse(value),
  );
  return continueSessionResponseSchema.parse(await response.json());
}

/** 空闲时切换工作模式；不触发模型或改变工具授权。 */
export async function setSessionMode(
  sessionId: string,
  value: SetSessionModeRequest,
): Promise<void> {
  await jsonRequest(
    `${sessionPath(sessionId)}/mode`,
    "PUT",
    setSessionModeRequestSchema.parse(value),
  );
}

/** Updates SQLite-owned Session associations and ordering. */
export async function updateSession(
  sessionId: string,
  value: UpdateSessionRequest,
): Promise<Session> {
  const response = await jsonRequest(
    sessionPath(sessionId),
    "PATCH",
    updateSessionRequestSchema.parse(value),
  );
  return createSessionResponseSchema.parse(await response.json()).session;
}

export async function deleteSession(sessionId: string): Promise<void> {
  await request(sessionPath(sessionId), { method: "DELETE" });
}

/** Resolves a span's content from Pi history on demand. */
export async function getTraceContent(sessionId: string, traceId: string, spanId: string) {
  const response = await request(
    `${sessionPath(sessionId)}/traces/${encodeURIComponent(traceId)}/${encodeURIComponent(spanId)}`,
  );
  return traceContentSchema.parse(await response.json());
}

/**
 * 读取当前分支首页，优先补齐最新引用，复用同会话已加载且父链匹配的不可变正文。
 * @param sessionId - 目标会话；known 必须来自该会话。
 * @param known - 已缓存正文；不会修改其内容。
 * @param signal - 切回、淘汰或失效时取消。
 * @returns 已按分支顺序补齐的历史首页；范围、父链或叶节点不一致时拒绝整页。
 */
export async function getLatestSessionHistory(
  sessionId: string,
  known: readonly PiSessionEntry[],
  signal: AbortSignal,
): Promise<SessionHistory> {
  const response = await request(sessionPath(sessionId) + "/history", { signal });
  const { leafId, nextCursor, leadingContinuation, imageRequests, ...page } =
    sessionHistorySchema.parse(await response.json());
  const { entries, references, order } = inspectSessionEntryPage(sessionId, page);
  const existing = new Map(known.map((entry) => [entry.id, entry]));
  for (const ref of [...references].reverse()) {
    signal.throwIfAborted();
    const entry = existing.get(ref.id);
    entries.set(
      ref.id,
      entry && entry.parentId === ref.parentId
        ? entry
        : await getReferencedSessionEntry(ref, signal),
    );
  }
  const ordered = order.map((id, index) => {
    const entry = entries.get(id);
    if (
      !entry ||
      (index && entry.parentId !== order[index - 1]) ||
      (!index && (entry.parentId === null) !== (nextCursor === null))
    )
      throw new Error("Invalid history branch.");
    return entry;
  });
  if ((ordered.at(-1)?.id ?? null) !== leafId || (!ordered.length && nextCursor !== null))
    throw new Error("Invalid history leaf.");
  return { entries: ordered, leafId, nextCursor, leadingContinuation, imageRequests };
}

/** Reads an older branch window; before is opaque and leafId stays pinned across live appends. */
export async function getSessionHistory(
  sessionId: string,
  before: string,
  leafId: string,
  signal?: AbortSignal,
): Promise<SessionHistory> {
  const query = new URLSearchParams({ before, leafId });
  const response = await request(
    `${sessionPath(sessionId)}/history?${query}`,
    signal ? { signal } : undefined,
  );
  return resolveSessionEntryPage(
    sessionId,
    sessionHistorySchema.parse(await response.json()),
    signal,
  );
}

/** Reads one physical append page; pass nextCursor as since until it is null. */
export async function getSessionEntries(
  sessionId: string,
  since?: string,
  signal?: AbortSignal,
  limit?: number,
): Promise<SessionEntriesResponse> {
  const query = new URLSearchParams(since !== undefined ? { since } : {});
  if (limit !== undefined) query.set("limit", String(limit));
  const path = query.toString();
  const response = await request(
    `${sessionPath(sessionId)}/entries${path ? `?${path}` : ""}`,
    signal ? { signal } : undefined,
  );
  return resolveSessionEntryPage(
    sessionId,
    sessionEntriesResponseSchema.parse(await response.json()),
    signal,
  );
}

export async function getSessionTree(
  sessionId: string,
  signal?: AbortSignal,
): Promise<SessionTreeResponse> {
  const response = await request(`${sessionPath(sessionId)}/tree`, signal ? { signal } : undefined);
  return sessionTreeResponseSchema.parse(await response.json());
}

/** Starts one Pi prompt and resolves once Pi accepts it for asynchronous execution. */
export async function promptSession(
  sessionId: string,
  value: PromptSessionRequest,
): Promise<RunAcceptance> {
  const response = await jsonRequest(
    `${sessionPath(sessionId)}/prompt`,
    "POST",
    promptSessionRequestSchema.parse(value),
  );
  return readRunAcceptance(response, sessionId);
}

/** Replaces the active branch's latest user message and starts a fresh response. */
export async function replaceSessionMessage(
  sessionId: string,
  value: ReplaceSessionMessageRequest,
): Promise<RunAcceptance> {
  const response = await jsonRequest(
    `${sessionPath(sessionId)}/replace`,
    "POST",
    replaceSessionMessageRequestSchema.parse(value),
  );
  return readRunAcceptance(response, sessionId);
}

export async function steerSession(
  sessionId: string,
  value: QueueSessionMessageRequest,
): Promise<RunAcceptance> {
  const response = await jsonRequest(
    `${sessionPath(sessionId)}/steer`,
    "POST",
    queueSessionMessageRequestSchema.parse(value),
  );
  return readRunAcceptance(response, sessionId);
}

export async function followUpSession(
  sessionId: string,
  value: QueueSessionMessageRequest,
): Promise<RunAcceptance> {
  const response = await jsonRequest(
    `${sessionPath(sessionId)}/follow-up`,
    "POST",
    queueSessionMessageRequestSchema.parse(value),
  );
  return readRunAcceptance(response, sessionId);
}

/**
 * 撤回指定会话中仍在等待的消息。条目已离开队列时也成功返回，不影响已开始的回复。
 * @param sessionId - 会话 ID。
 * @param messageId - 快照或实时队列帧中的待发消息 ID。
 * @returns 后端完成处理时返回，会话不存在或请求失败时抛出错误。
 */
export async function deleteQueuedSessionMessage(
  sessionId: string,
  messageId: string,
): Promise<void> {
  const id = compactUuidSchema.parse(messageId);
  await request(`${sessionPath(sessionId)}/queued-messages/${id}`, { method: "DELETE" });
}

export async function abortSession(sessionId: string): Promise<void> {
  await request(`${sessionPath(sessionId)}/abort`, { method: "POST" });
}

export async function compactSession(
  sessionId: string,
  value: CompactSessionRequest = {},
): Promise<void> {
  await jsonRequest(
    `${sessionPath(sessionId)}/compact`,
    "POST",
    compactSessionRequestSchema.parse(value),
  );
}

export async function forkSession(
  sessionId: string,
  value: ForkSessionRequest,
): Promise<ForkSessionResponse> {
  const response = await jsonRequest(
    `${sessionPath(sessionId)}/fork`,
    "POST",
    forkSessionRequestSchema.parse(value),
  );
  return forkSessionResponseSchema.parse(await response.json());
}

export async function labelSessionEntry(
  sessionId: string,
  value: LabelSessionEntryRequest,
): Promise<void> {
  await jsonRequest(
    `${sessionPath(sessionId)}/labels`,
    "POST",
    labelSessionEntryRequestSchema.parse(value),
  );
}

export async function setSessionName(sessionId: string, name: string): Promise<void> {
  await jsonRequest(
    `${sessionPath(sessionId)}/name`,
    "PUT",
    setSessionNameRequestSchema.parse({ name }),
  );
}

/** Clears the automatic title generation failure notice for the given session. */
export async function clearSessionTitleError(sessionId: string): Promise<void> {
  await request(`${sessionPath(sessionId)}/title-error`, { method: "DELETE" });
}

export async function setSessionModel(
  sessionId: string,
  value: SetSessionModelRequest,
): Promise<void> {
  await jsonRequest(
    `${sessionPath(sessionId)}/model`,
    "PUT",
    setSessionModelRequestSchema.parse(value),
  );
}

export async function setSessionThinkingLevel(
  sessionId: string,
  value: SetSessionThinkingLevelRequest,
): Promise<void> {
  await jsonRequest(
    `${sessionPath(sessionId)}/thinking-level`,
    "PUT",
    setSessionThinkingLevelRequestSchema.parse(value),
  );
}

export async function respondToSessionUi(
  sessionId: string,
  requestId: string,
  value: RespondSessionUiRequest,
): Promise<void> {
  await jsonRequest(
    `${sessionPath(sessionId)}/ui/${encodeURIComponent(requestId)}/respond`,
    "POST",
    respondSessionUiRequestSchema.parse(value),
  );
}

/** 返回会话观察页及采集降级状态；游标由服务端生成，不能跨会话复用。 */
export async function listSessionTraces(sessionId: string, signal?: AbortSignal, cursor?: string) {
  const response = await request(
    `${sessionPath(sessionId)}/traces${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    signal ? { signal } : undefined,
  );
  return listSessionTracesResponseSchema.parse(await response.json());
}

/** 按游标加载同一 Trace 的后续步骤，不从缺失父节点推断业务状态。 */
export async function getSessionTrace(
  sessionId: string,
  traceId: string,
  cursor?: string,
  signal?: AbortSignal,
) {
  const response = await request(
    `${sessionPath(sessionId)}/traces/${encodeURIComponent(traceId)}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
    signal ? { signal } : undefined,
  );
  return sessionTraceResponseSchema.parse(await response.json()).trace;
}

function jsonRequest(
  path: string,
  method: "POST" | "PUT" | "PATCH",
  body: unknown,
): Promise<Response> {
  return request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function sessionPath(sessionId: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}`;
}
