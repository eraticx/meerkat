import type { ContinueSessionResponse, SessionMode } from "@meerkat/protocol";
import { SessionBusyError } from "../errors.js";
import { SessionPlanActions, type PlanActionOptions } from "../planning/plan-actions.js";
import { startAcceptedContinuation } from "../execution/continuation-operation.js";
import { writeSessionMode } from "../planning/planning.js";
import { prepareSessionFork } from "../history/memory-fork.js";

/** Host 提供互斥与资源钩子；本模块只组合用户触发的工作流操作。 */
interface WorkflowActionOptions extends PlanActionOptions {
  recoverTools: () => void;
}

/** 组合模式切换、中断续写和隔离分叉；生命周期、调度和资源仍属于 SessionHost。 */
export class SessionWorkflowActions {
  public readonly plans: SessionPlanActions;

  public constructor(private readonly options: WorkflowActionOptions) {
    this.plans = new SessionPlanActions(options);
  }

  /** Cancels only an outstanding manual compact; a later prompt or automatic compact is never aborted. */
  public async cancelCompact(): Promise<void> {
    if (this.options.operation.kind === "compact") await this.options.operation.abort();
  }

  /** Prepares an isolated in-memory fork under the Host lock; registration still follows database commit. */
  public fork(entryId: string, position: "before" | "at") {
    return this.options.operation.run(
      "fork",
      () =>
        prepareSessionFork(
          this.options.session(),
          entryId,
          position,
          this.options.sessionsDirectory,
        ),
      false,
    );
  }

  /** 空闲且队列为空时切换模式，不触发模型或改变工具授权。 */
  public async setMode(mode: SessionMode): Promise<void> {
    await this.options.operation.run("mutation", async () => {
      const session = this.options.session();
      if (session.getSteeringMessages().length || session.getFollowUpMessages().length)
        throw new SessionBusyError();
      writeSessionMode(session.sessionManager, mode);
    });
  }

  /** 以失败回复或链末标记为并发令牌续写；过期目标拒绝，执行共用 Host 停止边界。 */
  public continueResponse(entryId: string): Promise<ContinueSessionResponse> {
    const options = this.options;
    return startAcceptedContinuation(entryId, {
      operation: options.operation,
      runHandle: options.runHandle,
      runExclusive: (task) => options.operation.run("continue", task),
      prepare: options.rebuild,
      after: options.rebuild,
      session: options.session,
      trace: () => options.operation.trace,
      recoverTools: options.recoverTools,
      isAborted: () => options.operation.abortRequested,
      observe: options.observe,
    });
  }
}
