import { ClipboardList, FilePenLine } from "lucide-react";
import type { PlanExecutionDetails, SessionPlan } from "@meerkat/protocol";
import { Button } from "@/components/ui/button";
import { t, useTranslation } from "@/lib/i18n";
import { SessionPlanExecuteButton } from "./session-plan-execute-button";

/** 展示计划及其已接受版本；查看可在执行中使用，同一版本不重复实施。 */
export function SessionPlanCards({
  plans,
  currentPlanId,
  executions,
  startingPlanId,
  disabled,
  onOpen,
  onExecute,
}: {
  readonly plans: readonly SessionPlan[];
  readonly currentPlanId: string | null;
  readonly executions: readonly PlanExecutionDetails[];
  readonly startingPlanId: string | null;
  readonly disabled: boolean;
  readonly onOpen: (planId: string) => void;
  readonly onExecute: (planId: string, revision: string) => Promise<boolean>;
}) {
  useTranslation();
  if (!plans.length) return null;
  return (
    <div className="my-5 space-y-2" aria-label={t("会话计划")}>
      {plans.map((plan) => (
        <article key={plan.id} className="rounded-lg border bg-muted/20 p-3">
          <div className="flex min-w-0 items-center gap-2">
            <ClipboardList className="size-4 shrink-0 text-muted-foreground" />
            <button
              type="button"
              onClick={() => onOpen(plan.id)}
              className="min-w-0 flex-1 truncate text-left text-sm font-medium hover:underline"
            >
              {plan.title}
            </button>
            {plan.id === currentPlanId ? (
              <span className="shrink-0 text-xs text-muted-foreground">{t("当前计划")}</span>
            ) : null}
          </div>
          <p className="mt-1 truncate text-xs text-muted-foreground" title={plan.fileName}>
            {plan.fileName}
          </p>
          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{t("随会话删除")}</span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => onOpen(plan.id)}>
                <FilePenLine />
                {t("查看 / 编辑")}
              </Button>
              <SessionPlanExecuteButton
                planId={plan.id}
                revision={plan.revision}
                executions={executions}
                starting={startingPlanId === plan.id}
                disabled={disabled}
                onClick={() => void onExecute(plan.id, plan.revision)}
              />
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}
