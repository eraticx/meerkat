import { Check, LoaderCircle, Play } from "lucide-react";
import type { PlanExecutionDetails } from "@meerkat/protocol";
import { Button } from "@/components/ui/button";
import { t, useTranslation } from "@/lib/i18n";
import { hasPlanExecution } from "@/features/session/lib/session-plan-execution";

/** 两个实施入口共用接受状态；未保存修改允许先保存，再由回调校验实际版本。 */
export function SessionPlanExecuteButton({
  planId,
  revision,
  executions,
  starting,
  dirty = false,
  disabled,
  onClick,
}: {
  readonly planId: string;
  readonly revision: string;
  readonly executions: readonly PlanExecutionDetails[];
  readonly starting: boolean;
  readonly dirty?: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  useTranslation();
  const accepted = !dirty && hasPlanExecution(executions, planId, revision);
  return (
    <Button size="sm" disabled={disabled || starting || accepted} onClick={onClick}>
      {accepted ? <Check /> : starting ? <LoaderCircle className="animate-spin" /> : <Play />}
      {t(accepted ? "已开始实施" : starting ? "正在启动…" : dirty ? "保存并实施" : "实施")}
    </Button>
  );
}
