import type { AgentSession, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  PLAN_EXECUTION_ENTRY_TYPE,
  planExecutionDetailsSchema,
  type SaveSessionPlanRequest,
  type SessionPlanDocument,
  type RunAcceptance,
  type RunHandle,
} from "@meerkat/protocol";
import { SessionBusyError } from "../errors.js";
import type { HostOperation } from "../host/host-operation.js";
import { SessionPlans, readSessionPlans } from "./plan-documents.js";
import { ApiServiceError } from "../../server/errors.js";
import { writeSessionMode } from "./planning.js";
import { startAcceptedPrompt } from "../execution/prompt-operation.js";

/** 用户计划操作依赖 Host 互斥、当前运行实例和会话存储，不自行管理生命周期。 */
export interface PlanActionOptions {
  /** Returns the just-committed Run at the accepted input/continuation boundary. */
  runHandle: () => RunHandle;
  operation: HostOperation;
  session: () => AgentSession;
  sessionsDirectory: string;
  rebuild: () => Promise<void>;
  /** 观察成功追加的 Entry；传入 null 解除当前操作的观察器。 */
  observe: (listener: ((entry: SessionEntry) => void) | null) => void;
}

/** 用户编辑与实施共用 Host 互斥；正文在本次实施接受前固定。 */
export class SessionPlanActions {
  public constructor(private readonly options: PlanActionOptions) {}

  /** 读取会话拥有的正文，运行期间也可查看原子保存的文件。 */
  public read(planId: string): Promise<SessionPlanDocument> {
    return this.documents().read(planId);
  }

  /** 空闲且无排队输入时按版本保存，冲突不覆盖现有文件。 */
  public save(planId: string, value: SaveSessionPlanRequest): Promise<SessionPlanDocument> {
    return this.options.operation.run("mutation", async () => {
      this.requireIdleQueue();
      return this.documents().save({ ...value, planId });
    });
  }

  /**
   * 按计划 ID 和预期版本校验后以隐藏指令启动，不生成用户消息。
   * 返回 Promise 在匹配标记追加时完成；接受前失败时拒绝，已提交的选择及模式保留。
   */
  public execute(planId: string, expectedRevision: string): Promise<RunAcceptance> {
    const options = this.options;
    let text = "";
    return startAcceptedPrompt<RunAcceptance>({
      sessionId: options.session().sessionId,
      operation: options.operation,
      runExclusive: (task) => options.operation.run("prompt", task),
      prepare: async () => {
        this.requireIdleQueue();
        const session = options.session();
        const manager = session.sessionManager;
        if (
          readSessionPlans(manager).planExecutions.some(
            (execution) => execution.planId === planId && execution.revision === expectedRevision,
          )
        )
          throw new ApiServiceError(
            "SESSION_PLAN_CONFLICT",
            "该计划版本已开始实施，请重新加载计划。",
          );
        const plans = this.documents();
        const plan = await plans.read(planId);
        plans.requireRevision(plan, expectedRevision);
        if (options.operation.abortRequested)
          throw new Error("Plan execution was stopped before acceptance.");
        text = `请按以下已保存的计划开始实施。计划：${plan.title}（${plan.fileName}），版本：${plan.revision}。本次实施以以下正文为准，按现有项目约束执行。\n\n${plan.content}`;
        plans.select(planId);
        writeSessionMode(manager, "normal");
      },
      prompt: async (onAccepted) => {
        options.observe((entry) => {
          if (
            entry.type !== "custom_message" ||
            entry.customType !== PLAN_EXECUTION_ENTRY_TYPE ||
            entry.display
          )
            return;
          const parsed = planExecutionDetailsSchema.safeParse(entry.details);
          if (
            parsed.success &&
            parsed.data.planId === planId &&
            parsed.data.revision === expectedRevision
          )
            onAccepted({ disposition: "accepted", run: options.runHandle() });
        });
        try {
          if (options.operation.abortRequested)
            throw new Error("Plan execution was stopped before acceptance.");
          await options.session().sendCustomMessage(
            {
              customType: PLAN_EXECUTION_ENTRY_TYPE,
              content: text,
              display: false,
              details: { version: 1, planId, revision: expectedRevision },
            },
            { triggerTurn: true },
          );
        } finally {
          options.observe(null);
        }
      },
      after: options.rebuild,
      onSettled: () => undefined,
    });
  }

  private documents(): SessionPlans {
    return new SessionPlans(this.options.session().sessionManager, this.options.sessionsDirectory);
  }

  private requireIdleQueue(): void {
    const session = this.options.session();
    if (session.getSteeringMessages().length || session.getFollowUpMessages().length)
      throw new SessionBusyError();
  }
}
