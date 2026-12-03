import type { RunAcceptance, SaveSessionPlanRequest } from "@meerkat/protocol";
import type { SessionRegistry } from "../registry.js";
import { deleteSessionPlans, readStoredPlanDocument } from "./plan-documents.js";
import { readStoredSessionPlan } from "./plan-projection.js";
import type { SessionRepository } from "../repository.js";
import { SessionNotFoundError } from "../errors.js";
import { ApiServiceError } from "../../server/errors.js";
import { readSessionPlanPage } from "./plan-page.js";
import { readPlanExecutionStatus } from "./plan-execution-status.js";

/** 计划 API 的会话解析入口；读写和调度仍由对应 Host 持有。 */
export class SessionPlanService {
  public constructor(
    private readonly registry: SessionRegistry,
    private readonly sessionsDirectory: string,
    private readonly repository: SessionRepository,
  ) {}

  /** Reads a pinned metadata page without creating a Host; signed cursors retain their original branch. */
  public page(sessionId: string, cursor?: string) {
    return this.repository.runtime.readView(() => {
      const metadata = this.repository.getSession(sessionId);
      if (!metadata) throw new SessionNotFoundError();
      return readSessionPlanPage(
        this.repository.runtime,
        sessionId,
        this.repository.runtime.latestEntryId(sessionId),
        cursor,
      );
    });
  }

  /** Reads only the requested version's bounded branch proof; never creates a Host or an execution permit. */
  public executionStatus(sessionId: string, planId: string, revision: string, cursor?: string) {
    return this.repository.runtime.readView(() => {
      const metadata = this.repository.getSession(sessionId);
      if (!metadata) throw new SessionNotFoundError();
      return readPlanExecutionStatus(
        this.repository.runtime,
        sessionId,
        this.repository.runtime.latestEntryId(sessionId),
        planId,
        revision,
        cursor,
      );
    });
  }

  /** 会话释放 Host 后删除伴随目录；不加载已删除的运行实例。 */
  public delete(sessionId: string): Promise<void> {
    return deleteSessionPlans(this.sessionsDirectory, sessionId);
  }

  /** 读取当前会话拥有的计划，文件路径由后端解析。 */
  public async read(sessionId: string, planId: string) {
    const host = this.registry.peek(sessionId);
    if (host && !host.isInvalid) return host.workflow.plans.read(planId);
    const plan = this.repository.runtime.readView(() => {
      const metadata = this.repository.getSession(sessionId);
      if (!metadata) throw new SessionNotFoundError();
      return readStoredSessionPlan(this.repository.runtime, sessionId, planId);
    });
    if (!plan) throw new ApiServiceError("SESSION_PLAN_NOT_FOUND", "计划不存在。");
    return readStoredPlanDocument(this.sessionsDirectory, sessionId, plan);
  }

  /** 使用 Host 互斥按版本保存，冲突时保留现有正文。 */
  public async save(sessionId: string, planId: string, value: SaveSessionPlanRequest) {
    return (await this.registry.get(sessionId)).workflow.plans.save(planId, value);
  }

  /** 提交固定版本的实施任务，不自动重复请求模型。 */
  public async execute(
    sessionId: string,
    planId: string,
    expectedRevision: string,
  ): Promise<RunAcceptance> {
    return (await this.registry.get(sessionId)).workflow.plans.execute(planId, expectedRevision);
  }
}
