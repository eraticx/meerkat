import type {
  PlanExecutionDetails,
  SessionPlan,
  SessionPlanPage,
  SessionSnapshot,
} from "@meerkat/protocol";

const PLAN_METADATA_LIMIT = 128;
const PLAN_EXECUTION_LIMIT = 128;

/** Product plan metadata stays independent from the currently loaded message-history window. */
export interface SessionPlanState {
  readonly plans: readonly SessionPlan[];
  readonly currentPlanId: string | null;
  readonly planExecutions: readonly PlanExecutionDetails[];
  /** Retains only the pinned scope; its arrays live in the bounded collections, never in a second homepage copy. */
  readonly planPage: Pick<
    SessionPlanPage,
    "sessionId" | "atRecordId" | "leafId" | "nextCursor"
  > | null;
}

/** A new bounded homepage replaces its window; omitted live metadata preserves loaded plans. */
export function sessionPlanState(
  input: Pick<SessionSnapshot, "currentPlanId" | "planPage">,
  current?: SessionPlanState,
): SessionPlanState {
  const planPage = input.planPage
    ? {
        sessionId: input.planPage.sessionId,
        atRecordId: input.planPage.atRecordId,
        leafId: input.planPage.leafId,
        nextCursor: input.planPage.nextCursor,
      }
    : (current?.planPage ?? null);
  const plans = input.planPage?.plans ?? current?.plans ?? [];
  const executions = input.planPage?.planExecutions ?? current?.planExecutions ?? [];
  return {
    plans: plans.length > PLAN_METADATA_LIMIT ? plans.slice(-PLAN_METADATA_LIMIT) : plans,
    planExecutions:
      executions.length > PLAN_EXECUTION_LIMIT
        ? executions.slice(-PLAN_EXECUTION_LIMIT)
        : executions,
    currentPlanId:
      input.currentPlanId === undefined ? (current?.currentPlanId ?? null) : input.currentPlanId,
    planPage,
  };
}

/** Remembers only recently inspected metadata; the full catalog stays on the Backend, independently of native history. */
export function withSessionPlan<T extends SessionPlanState>(state: T, plan: SessionPlan): T {
  const previous = state.plans.find((value) => value.id === plan.id);
  if (
    previous?.revision === plan.revision &&
    previous.title === plan.title &&
    previous.fileName === plan.fileName &&
    previous.updatedAt === plan.updatedAt
  )
    return state;
  // Structural typing also permits a full document here; copy the metadata whitelist to exclude Markdown.
  const metadata: SessionPlan = {
    id: plan.id,
    title: plan.title,
    fileName: plan.fileName,
    revision: plan.revision,
    updatedAt: plan.updatedAt,
  };
  const plans = [...state.plans.filter((value) => value.id !== plan.id), metadata];
  return { ...state, plans: plans.slice(-PLAN_METADATA_LIMIT) };
}

/** 判断当前分支是否已接受指定计划版本；空摘要及其他计划、版本均不匹配。 */
export function hasPlanExecution(
  executions: readonly PlanExecutionDetails[],
  planId: string,
  revision: string,
): boolean {
  return executions.some(
    (execution) => execution.planId === planId && execution.revision === revision,
  );
}

/** 补充已确认的接受事实；同一版本的 HTTP 与流式确认复用原状态，不重复记录。 */
export function withPlanExecution<
  T extends {
    readonly planExecutions: readonly PlanExecutionDetails[];
    readonly planPage?: SessionPlanState["planPage"];
  },
>(state: T, execution: PlanExecutionDetails): T {
  if (hasPlanExecution(state.planExecutions, execution.planId, execution.revision)) return state;
  const executions = [...state.planExecutions, execution];
  return {
    ...state,
    planExecutions: executions.slice(-PLAN_EXECUTION_LIMIT),
  };
}
