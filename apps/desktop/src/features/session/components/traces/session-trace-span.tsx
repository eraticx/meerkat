import { getTraceContent } from "@meerkat/local-client";
import { Tabs } from "@base-ui/react/tabs";
import { useState } from "react";
import { Bot, ChevronRight, Wrench } from "lucide-react";
import type { TraceContent, TraceSpan } from "@meerkat/protocol";
import { formatNumber, t } from "@/lib/i18n";
import { traceFailureKindLabel, traceFailureStageLabel } from "./trace-diagnostics";

/** 单步骤展示负责按需正文、标准元数据和实际耗时，不持有会话执行状态。 */
export function TraceSpanItem({
  span,
  sessionId,
  rootStart,
  totalDuration,
  depth,
}: {
  readonly span: TraceSpan;
  readonly sessionId: string;
  readonly rootStart: string;
  readonly totalDuration: number;
  readonly depth: number;
}) {
  const [content, setContent] = useState<TraceContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const canLoad =
    typeof span.attributes["pi.entry.id"] === "string" ||
    (typeof span.attributes["pi.assistant_entry.id"] === "string" &&
      span.attributes["pi.assistant_entry.id"].length > 0);
  const loadContent = async () => {
    if (loading) return;
    setLoading(true);
    setError(false);
    try {
      setContent(await getTraceContent(sessionId, span.traceId, span.spanId));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  };
  const duration = span.endTime ? span.durationMs : null;
  const offset = Math.max(
    0,
    Math.min(98.5, ((Date.parse(span.startTime) - Date.parse(rootStart)) / totalDuration) * 100),
  );
  const width = Math.max(
    1.5,
    Math.min(
      100 - offset,
      ((duration ?? Date.now() - Date.parse(span.startTime)) / totalDuration) * 100,
    ),
  );
  const isModel = span.name === "pi.model";
  const isTool = span.name.startsWith("tool.");
  const title = isModel
    ? t("模型")
    : isTool
      ? `${t("工具")} · ${span.name.slice(5)}`
      : span.name === "pi.compaction"
        ? t("上下文压缩")
        : span.name;
  const input = span.attributes["gen_ai.usage.input_tokens"];
  const output = span.attributes["gen_ai.usage.output_tokens"];
  const failureStage = traceFailureStageLabel(span.attributes["meerkat.error.stage"]);
  const failureKind = traceFailureKindLabel(span.attributes["meerkat.error.kind"]);
  const errorType = span.attributes["meerkat.error.type"];
  const errorCode = span.attributes["meerkat.error.detail_code"] ?? span.status.message;
  const providerStatus = span.attributes["meerkat.error.provider_status"];
  const providerCode = span.attributes["meerkat.error.provider_code"];
  const providerParameter = span.attributes["meerkat.error.provider_parameter"];
  const inputValue = content?.input;
  const outputValue = content?.output;
  const detail =
    span.status.code === "ERROR"
      ? t("执行失败")
      : duration === null
        ? t("进行中")
        : isModel && (typeof input === "number" || typeof output === "number")
          ? `${t("输入")} ${typeof input === "number" ? formatNumber(input) : "-"} · ${t("输出")} ${typeof output === "number" ? formatNumber(output) : "-"}`
          : t("已完成");
  return (
    <details
      className="group/step border-t border-border/40 px-4 py-2 first:border-t-0"
      style={{ paddingLeft: `${16 + depth * 12}px` }}
      onToggle={(event) => {
        if (event.currentTarget.open && canLoad && !content) void loadContent();
      }}
    >
      <summary className="flex cursor-pointer list-none items-start gap-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform group-open/step:rotate-90" />
        {isModel ? (
          <Bot className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        ) : (
          <Wrench className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium" title={title}>
            {title}
          </span>
          <span
            className={`block truncate text-xs ${span.status.code === "ERROR" ? "text-destructive" : "text-muted-foreground"}`}
          >
            {span.status.code === "ERROR" ? (failureKind ?? detail) : detail}
          </span>
          {span.status.code === "ERROR" ? (
            <span className="block truncate text-xs text-destructive">
              {failureStage ?? t("未分类错误")}
            </span>
          ) : null}
        </span>
        <span className="shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground">
          {duration === null ? t("进行中") : formatDuration(duration)}
        </span>
      </summary>
      <div className="ml-[3.375rem] mt-2 h-1 rounded-full bg-muted" aria-hidden="true">
        <div
          className={`h-full rounded-full ${span.status.code === "ERROR" ? "bg-destructive" : isModel ? "bg-primary" : "bg-muted-foreground/70"}`}
          style={{ marginLeft: `${offset}%`, width: `${width}%` }}
        />
      </div>
      <Tabs.Root
        defaultValue={isModel ? "output" : "input"}
        className="ml-[3.375rem] min-w-0 pt-3 pb-1 hidden group-open/step:block"
      >
        <Tabs.List className="flex border-b text-xs" aria-label={t("步骤输入和输出")}>
          <Tabs.Tab
            value="input"
            className="border-b-2 border-transparent px-3 py-1.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[active]:border-primary data-[active]:font-medium data-[active]:text-foreground"
          >
            {t("输入")}
          </Tabs.Tab>
          <Tabs.Tab
            value="output"
            className="border-b-2 border-transparent px-3 py-1.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[active]:border-primary data-[active]:font-medium data-[active]:text-foreground"
          >
            {t("输出")}
          </Tabs.Tab>
          <Tabs.Tab
            value="metadata"
            className="border-b-2 border-transparent px-3 py-1.5 text-muted-foreground data-[active]:border-primary data-[active]:text-foreground"
          >
            {t("详细信息")}
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="input" className="min-w-0 pt-2 text-xs text-muted-foreground">
          <TracePayload value={inputValue} loading={loading} error={error} />
        </Tabs.Panel>
        <Tabs.Panel value="output" className="min-w-0 pt-2 text-xs text-muted-foreground">
          <TracePayload value={outputValue} loading={loading} error={error} />
        </Tabs.Panel>
        <Tabs.Panel value="metadata" className="min-w-0 pt-2 text-xs text-muted-foreground">
          {span.status.code === "ERROR" ? (
            <div className="mb-2 space-y-1 rounded border border-destructive/30 bg-destructive/5 p-2 text-destructive">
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
            </div>
          ) : null}
          <TracePayload
            value={{
              kind: span.kind,
              attributes: span.attributes,
              resource: span.resource,
              scope: span.scope,
              events: span.events,
              links: span.links,
              dropped: span.dropped,
              localDropped: span.localDropped,
            }}
            loading={false}
            error={false}
          />
        </Tabs.Panel>
      </Tabs.Root>
    </details>
  );
}

/** 仅按已观察到的父子关系缩进，缺失或循环父引用不会导致递归或伪造祖先。 */
export function spanDepth(span: TraceSpan, spans: readonly TraceSpan[]): number {
  const seen = new Set([span.spanId]);
  let parentId = span.parentSpanId,
    depth = 0;
  while (parentId && depth < 6) {
    if (seen.has(parentId)) break;
    seen.add(parentId);
    const parent = spans.find((candidate) => candidate.spanId === parentId);
    if (!parent) break;
    if (parent.name.startsWith("tool.")) depth++;
    parentId = parent.parentSpanId;
  }
  return depth;
}

function TracePayload({
  value,
  loading,
  error,
}: {
  readonly value: unknown;
  readonly loading: boolean;
  readonly error: boolean;
}) {
  if (value === undefined) {
    return <p>{loading ? t("刷新中") : error ? t("关联内容不可用") : t("未记录")}</p>;
  }
  return (
    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border bg-muted/20 p-2">
      {formatTraceValue(value)}
    </pre>
  );
}

function formatTraceValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** 统一执行记录列表与步骤的耗时显示。 */
export function formatDuration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds)) return "-";
  if (milliseconds < 1_000) return `${formatNumber(Math.round(milliseconds))}ms`;
  if (milliseconds < 60_000)
    return `${formatNumber(milliseconds / 1_000, { maximumFractionDigits: 1 })}s`;
  const minutes = Math.floor(milliseconds / 60_000);
  return `${formatNumber(minutes)}m ${formatNumber(Math.floor((milliseconds % 60_000) / 1_000))}s`;
}
