import { ApiServiceError } from "../../server/errors.js";
import { SessionNotFoundError } from "../errors.js";
import type { SessionRepository } from "../repository.js";

/** 会话任务查询不创建 Agent，不恢复历史工具结果。 */
export class SessionTaskService {
  public constructor(private readonly repository: SessionRepository) {}

  /** 返回当前表中的有界摘要页；会话不存在或游标失效时抛出业务错误。 */
  public page(sessionId: string, cursor?: string) {
    this.requireSession(sessionId);
    return this.repository.runtime.taskGroups.page(sessionId, cursor);
  }

  /** 按会话和 groupId 返回完整组；跨会话或不存在的业务身份均拒绝。 */
  public get(sessionId: string, groupId: string) {
    this.requireSession(sessionId);
    const group = this.repository.runtime.taskGroups.get(sessionId, groupId);
    if (!group) throw new ApiServiceError("TASK_GROUP_NOT_FOUND", "当前会话中不存在该任务组。");
    return group;
  }

  private requireSession(sessionId: string): void {
    if (!this.repository.getSession(sessionId)) throw new SessionNotFoundError();
  }
}
