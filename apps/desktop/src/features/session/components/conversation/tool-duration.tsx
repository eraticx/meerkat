import { useEffect, useState } from "react";

import { formatNumber, useTranslation } from "@/lib/i18n";
import type { SessionToolView } from "@/features/session/state/session-store";

/**
 * 展示工具的实时等待时间或 Pi 记录的最终执行耗时。
 * 等待时间从页面收到开始事件后计算，包含审批等待；未知开始时间或旧结果不显示数字。
 * @param props - 当前工具视图与会话活动状态；只有已观测的运行中调用创建计时器。
 * @returns 紧凑的耗时标签，无已知时间时返回 null；结束或卸载时清理计时器。
 */
export function ToolDuration({
  tool,
  active,
}: {
  readonly tool: SessionToolView;
  readonly active: boolean;
}) {
  const { t } = useTranslation();
  const [elapsedMs, setElapsedMs] = useState(0);
  const startedAt = tool.startedAt;
  const waiting = active && tool.status === "running" && startedAt !== undefined;

  useEffect(() => {
    if (!waiting || startedAt === undefined) return;
    const update = () => setElapsedMs(Math.max(0, performance.now() - startedAt));
    update();
    const timer = window.setInterval(update, 1_000);
    return () => window.clearInterval(timer);
  }, [waiting, startedAt]);

  const durationMs =
    tool.status === "completed" ? tool.durationMs : waiting ? elapsedMs : undefined;
  if (durationMs === undefined) return null;
  const duration =
    waiting && durationMs < 60_000
      ? `${formatNumber(Math.floor(durationMs / 1_000))}s`
      : formatToolDuration(durationMs);

  return (
    <span
      className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums"
      title={waiting ? t("从本次工具调用开始等待的时间，包含审批等待") : undefined}
    >
      {t(waiting ? "已等待约 {duration}" : "耗时 {duration}", { duration })}
    </span>
  );
}

/** Formats known execution times using the same ms/s/m notation as the trace panel. */
function formatToolDuration(milliseconds: number): string {
  if (milliseconds < 1_000) return `${formatNumber(Math.round(milliseconds))}ms`;
  if (milliseconds < 60_000)
    return `${formatNumber(milliseconds / 1_000, { maximumFractionDigits: 1 })}s`;
  const minutes = Math.floor(milliseconds / 60_000);
  return `${formatNumber(minutes)}m ${formatNumber(Math.floor((milliseconds % 60_000) / 1_000))}s`;
}
