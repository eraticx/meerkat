import type { ReorderSessionsRequest, Session } from "@meerkat/protocol";

import type { SessionRegistry } from "./registry.js";
import type { SessionRecord, SessionRepository } from "./repository.js";

/** 基于会话元数据管理侧边栏列表、运行状态和完整分组排序，不加载会话文件。 */
export class SessionListService {
  public constructor(
    private readonly repository: SessionRepository,
    private readonly registry: SessionRegistry,
  ) {}

  /** @returns 按持久化顺序返回的轻量会话元数据。 */
  public listSessions(): Session[] {
    return this.repository.listSessions().map(toSession);
  }

  /** @returns 已加载且仍在运行的会话 ID，不恢复运行实例。 */
  public listActiveSessionIds(): string[] {
    return this.registry.listActiveSessionIds();
  }

  /**
   * 原子保存完整分组顺序并同步已加载 Host，不中断运行任务。
   * @param request - 项目归属及包含归档项的全部会话 ID。
   * @returns 保存后的轻量列表元数据。
   * @throws {SessionBusyError} 会话正在进行工作区切换或删除。
   * @throws {SessionOrderConflictError} 分组的完整会话集合已变化。
   */
  public reorderSessions(request: ReorderSessionsRequest): Session[] {
    for (const sessionId of request.sessionIds) this.registry.assertStable(sessionId);
    const records = this.repository.reorderSessions(request.projectId, request.sessionIds);
    for (const record of records) this.registry.peek(record.sessionId)?.updateMetadata(record);
    return records.map(toSession);
  }
}

/**
 * 将持久化记录转换为公开会话元数据，不读取 Pi 内容。
 * @param metadata - 当前持久化的会话记录。
 * @returns 包含当前分支模式、排序值、置顶状态及 ISO 时间的会话描述。
 */
export function toSession(metadata: SessionRecord): Session {
  return {
    sessionId: metadata.sessionId,
    name: metadata.title,
    projectId: metadata.projectId,
    workDirectory: metadata.workDirectory,
    agentId: metadata.agentId,
    permissionMode: metadata.permissionMode,
    sortOrder: metadata.sortOrder,
    pinned: metadata.pinned,
    archived: metadata.archived,
    model: metadata.model,
    thinkingLevel: metadata.thinkingLevel,
    mode: metadata.mode,
    createdAt: metadata.createdAt.toISOString(),
    updatedAt: metadata.updatedAt.toISOString(),
  };
}
