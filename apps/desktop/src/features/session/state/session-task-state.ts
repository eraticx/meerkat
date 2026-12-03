import type { SessionView } from "./session-store";

/** 徽标与滚动避让共用实际执行条件；暂停、停止和无关 Run 均不激活旧进度。 */
export function getSessionTaskProgress(
  view: Pick<SessionView, "currentTaskGroup" | "activeRun" | "isActive"> | null | undefined,
  isStopping = false,
) {
  const group = view?.currentTaskGroup;
  const run = view?.activeRun;
  if (
    isStopping ||
    !view?.isActive ||
    !group ||
    group.status !== "active" ||
    !run ||
    group.lastRunId !== run.id ||
    !["pending", "running", "waiting_approval", "waiting_input"].includes(run.status)
  )
    return null;
  if (!group.todos.some((todo) => todo.status === "pending" || todo.status === "in_progress"))
    return null;
  return {
    group,
    running: run.status === "running",
    waitingFor:
      run.status === "waiting_input"
        ? ("input" as const)
        : run.status === "waiting_approval"
          ? ("approval" as const)
          : ("pending" as const),
  };
}
