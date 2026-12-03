import type { CanvasAction, CanvasExecutionSummary } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";

export const canvasStatusLabels = {
  accepted: "已接收",
  submitting: "提交中",
  running: "进行中",
  completed: "已完成",
  failed: "失败",
  unknown: "结果未知",
  cancelled: "已取消",
};

export const canvasActionLabels: Record<CanvasAction, string> = {
  "generate-image": "图片生成",
  "generate-video": "视频生成",
  "optimize-prompt": "提示词优化",
};

/** 活动视频展示供应商进度，终态使用执行结论。 */
export function canvasExecutionDisplayStatus(record: CanvasExecutionSummary): string {
  const progress =
    record.action === "generate-video" && record.status === "running"
      ? record.metadata.videoProgress
      : undefined;
  if (!progress) return canvasStatusLabels[record.status];
  if (record.metadata.phase === "persisting-results") return "保存中";
  const label = { queued: "排队中", running: "生成中", downloading: "下载中" }[progress.status];
  return progress.percent === null || progress.status === "downloading"
    ? label
    : `${label} ${Math.round(progress.percent)}%`;
}

/** 画布顶部的执行状态，用户可由此定位执行及历史。 */
export function CanvasExecutionSummaryBar({
  summary,
  onOpen,
}: {
  readonly summary: CanvasExecutionSummary;
  readonly onOpen: () => void;
}) {
  return (
    <div className="flex items-center gap-2 border-b px-4 py-1.5 text-xs text-muted-foreground">
      <span>
        {canvasActionLabels[summary.action]} · {canvasExecutionDisplayStatus(summary)}
        {summary.closedAt === null ? " · 项目执行槽占用中" : ""}
      </span>
      <Button size="sm" variant="ghost" onClick={onOpen}>
        查看执行与候选
      </Button>
    </div>
  );
}
