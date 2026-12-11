import { getSessionTrace } from "@meerkat/local-client";
import { useState } from "react";
import { Activity, ChevronRight, LoaderCircle, RefreshCw, X } from "lucide-react";
import type { SessionTrace, TraceSpan, TelemetryStatus } from "@meerkat/protocol";
import { formatDate, formatNumber, t, useTranslation } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TraceSpanItem, spanDepth, formatDuration } from "./session-trace-span";
import { traceFailureKindLabel, traceFailureStageLabel } from "./trace-diagnostics";

/** Shows recent runs as an execution record; failed loads do not imply an empty history. */
export function TraceSidebar({
  traces,
  loading,
  error,
  onRefresh,
  onClose,
  telemetry,
  hasMore,
  loadingHistory,
  onLoadHistory,
}: {
  readonly traces: readonly SessionTrace[] | null;
  readonly loading: boolean;
  readonly error: boolean;
  readonly onRefresh: () => void;
  readonly onClose?: () => void;
  readonly telemetry: TelemetryStatus | null;
  readonly hasMore: boolean;
  readonly loadingHistory: boolean;
  readonly onLoadHistory: () => void;
}) {
  useTranslation();
  const latest = traces?.[0];
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <Activity className="size-4 shrink-0" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{t("执行记录")}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("刷新")}
          aria-label={t("刷新")}
          disabled={loading}
          onClick={onRefresh}
        >
          <RefreshCw className={loading ? "animate-spin" : ""} />
        </Button>
        {onClose ? (
          <Button
            variant="ghost"
            size="icon-sm"
            title={t("关闭")}
            aria-label={t("关闭")}
            onClick={onClose}
          >
            <X />
          </Button>
        ) : null}
      </header>
      <ScrollArea className="min-h-0 flex-1">
        {telemetry &&
        (telemetry.storage === "unavailable" ||
          !telemetry.enabled ||
          telemetry.droppedSpans > 0 ||
          telemetry.droppedActiveSpans > 0) ? (
          <p role="status" className="border-b px-4 py-2 text-xs text-muted-foreground">
            {telemetry.storage === "unavailable"
              ? t("本地执行记录存储不可用")
              : !telemetry.enabled
                ? t("执行记录采集已关闭")
                : t("部分执行记录未保存")}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="border-b px-4 py-2 text-xs text-destructive">
            {t("执行记录加载失败")}
          </p>
        ) : null}
        {traces && latest ? (
          <>
            <div className="grid grid-cols-3 border-b">
              {[
                [t("模型步骤"), latest.modelCount],
                [t("工具调用"), latest.toolCount],
                [t("累计耗时"), formatDuration(traceDuration(latest))],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0 border-r px-4 py-3 last:border-r-0">
                  <div className="truncate text-xs text-muted-foreground">{label}</div>
                  <div
                    className="mt-1 truncate text-base font-semibold tabular-nums"
                    title={String(value)}
                  >
                    {value}
                  </div>
                </div>
              ))}
            </div>
            <TraceItem key={latest.traceId} trace={latest} recent />
            {traces.length > 1 ? (
              <div className="border-t">
                <h3 className="px-4 py-3 text-xs font-medium text-muted-foreground">
                  {t("历史运行")}
                </h3>
                {traces.slice(1).map((trace) => (
                  <TraceItem key={trace.traceId} trace={trace} />
                ))}
              </div>
            ) : null}
            {hasMore ? (
              <Button
                variant="ghost"
                className="m-3"
                disabled={loadingHistory}
                onClick={onLoadHistory}
              >
                {loadingHistory ? t("加载中") : t("加载更早记录")}
              </Button>
            ) : null}
          </>
        ) : loading || !error ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">
            {loading ? t("刷新中") : t("暂无执行记录")}
          </p>
        ) : null}
      </ScrollArea>
    </>
  );
}

function traceSteps(trace: SessionTrace): TraceSpan[] {
  return trace.spans.filter((span) => span.spanId !== trace.rootSpanId && span.name !== "pi.agent");
}

function traceDuration(trace: SessionTrace): number {
  const root = trace.spans.find((span) => span.spanId === trace.rootSpanId);
  if (root?.endTime) return root.durationMs;
  return Math.max(
    0,
    Date.parse(trace.endTime ?? new Date().toISOString()) - Date.parse(trace.startTime),
  );
}

function TraceItem({
  trace,
  recent = false,
}: {
  readonly trace: SessionTrace;
  readonly recent?: boolean;
}) {
  const [additional, setAdditional] = useState<{
    spans: TraceSpan[];
    cursor: string | null;
    requested: string;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const merged = new Map((additional?.spans ?? []).map((span) => [span.spanId, span]));
  for (const span of trace.spans) merged.set(span.spanId, span);
  const allSpans = [...merged.values()].sort(
    (a, b) => a.startTime.localeCompare(b.startTime) || a.spanId.localeCompare(b.spanId),
  );
  const visibleTrace = { ...trace, spans: allSpans };
  const root = trace.spans.find((span) => span.spanId === trace.rootSpanId);
  const steps = traceSteps(visibleTrace);
  const duration = Math.max(traceDuration(trace), 1);
  const nextCursor =
    additional?.cursor ??
    (additional && trace.spanCount > allSpans.length ? additional.requested : trace.nextSpanCursor);
  const loadMore = async () => {
    if (loadingMore || !nextCursor) return;
    setLoadingMore(true);
    setLoadError(false);
    try {
      const page = await getSessionTrace(trace.sessionId, trace.traceId, nextCursor);
      const values = new Map(allSpans.map((span) => [span.spanId, span]));
      for (const span of page.spans) values.set(span.spanId, span);
      setAdditional({
        spans: [...values.values()],
        cursor: page.nextSpanCursor,
        requested: nextCursor,
      });
    } catch {
      setLoadError(true);
    } finally {
      setLoadingMore(false);
    }
  };
  const outcome = root?.attributes["meerkat.operation.outcome"];
  const failureStage = traceFailureStageLabel(root?.attributes["meerkat.error.stage"]);
  const failureKind = traceFailureKindLabel(root?.attributes["meerkat.error.kind"]);
  const errorType = root?.attributes["meerkat.error.type"];
  const errorCode = root?.attributes["meerkat.error.detail_code"];
  const providerStatus = root?.attributes["meerkat.error.provider_status"];
  const providerCode = root?.attributes["meerkat.error.provider_code"];
  const providerParameter = root?.attributes["meerkat.error.provider_parameter"];
  const runId = root?.attributes["meerkat.run.id"];
  const finalization = root?.attributes["meerkat.run.finalization"];
  return (
    <details className="group/run border-b last:border-b-0" open={recent ? true : undefined}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 hover:bg-muted/40 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open/run:rotate-90" />
        {!trace.active ? (
          <Activity className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <LoaderCircle className="size-4 shrink-0 animate-spin text-primary" />
        )}
        <span className="min-w-0 flex-1">
          <span
            className="block min-w-0 flex-1 truncate whitespace-nowrap text-sm font-medium"
            title={trace.userInputPreview}
          >
            {trace.userInputPreview ?? (recent ? t("最近运行") : t("运行"))}
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground tabular-nums">
            {root
              ? formatDate(root.startTime, {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })
              : ""}
            {" · "}
            {formatNumber(trace.modelCount)} {t("模型步骤")}
            {" · "}
            {formatNumber(trace.toolCount)} {t("工具调用")}
          </span>
        </span>
        <span
          className={`shrink-0 text-xs ${root?.status.code === "ERROR" ? "text-destructive" : "text-muted-foreground"}`}
        >
          {root?.status.code === "ERROR"
            ? t("执行失败")
            : outcome === "interrupted"
              ? t("已中断")
              : outcome === "completed"
                ? t("已完成")
                : trace.active
                  ? t("进行中")
                  : t("部分记录")}
        </span>
      </summary>
      <div className="pb-2">
        {!root && !trace.active ? (
          <p className="px-4 pb-2 text-xs text-muted-foreground">
            {t("缺少根记录，无法确认本次操作结果")}
          </p>
        ) : null}
        {root?.status.code === "ERROR" ? (
          <div className="mx-4 mb-2 space-y-1 rounded border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            {root.status.message ? <p className="font-mono">{root.status.message}</p> : null}
            {failureStage ? <p>{t("失败阶段：{stage}", { stage: failureStage })}</p> : null}
            {failureKind ? <p>{failureKind}</p> : null}
            {typeof errorType === "string" ? (
              <p>{t("错误类型：{type}", { type: errorType })}</p>
            ) : null}
            {typeof errorCode === "string" ? (
              <p>{t("错误代码：{code}", { code: errorCode })}</p>
            ) : null}
            {typeof providerStatus === "number" ? (
              <p>{t("上游 HTTP 状态：{status}", { status: providerStatus })}</p>
            ) : null}
            {typeof providerCode === "string" ? (
              <p>{t("上游错误：{code}", { code: providerCode })}</p>
            ) : null}
            {typeof providerParameter === "string" ? (
              <p>{t("上游参数：{parameter}", { parameter: providerParameter })}</p>
            ) : null}
            {typeof runId === "string" ? <p>{t("Run ID：{id}", { id: runId })}</p> : null}
            {finalization === "pending_recovery" ? (
              <p>{t("运行状态待恢复，将在会话恢复后处理")}</p>
            ) : null}
            {finalization === "failed" ? <p>{t("Run收尾失败")}</p> : null}
            {!failureStage &&
            !failureKind &&
            typeof errorType !== "string" &&
            typeof errorCode !== "string" &&
            typeof providerStatus !== "number" &&
            typeof providerCode !== "string" ? (
              <p>{t("该执行记录没有详细失败诊断")}</p>
            ) : null}
          </div>
        ) : null}
        {steps.length === 0 ? (
          <p className="px-4 py-3 text-xs text-muted-foreground">{t("暂无步骤")}</p>
        ) : (
          steps.map((span) => (
            <TraceSpanItem
              key={span.spanId}
              span={span}
              sessionId={trace.sessionId}
              rootStart={trace.startTime}
              totalDuration={duration}
              depth={spanDepth(span, allSpans)}
            />
          ))
        )}
        {nextCursor && allSpans.length < trace.spanCount ? (
          <Button
            variant="ghost"
            className="ml-4"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? t("加载中") : t("加载更多步骤")}
          </Button>
        ) : null}
        {loadError ? (
          <p role="alert" className="px-4 text-xs text-destructive">
            {t("执行步骤加载失败")}
          </p>
        ) : null}
      </div>
    </details>
  );
}
