import type { SessionPerformance, TelemetrySpanSnapshot } from "@meerkat/protocol";

/** 可合并的模型 Span 统计；输出耗时与总输出 token 始终来自同一批有效样本。 */
export interface ModelPerformanceTotals {
  firstTokenTotalMs: number;
  firstTokenCount: number;
  generationMs: number;
  outputTokens: number;
}

/** 创建无样本的累加器，供内存视图与 Worker 落盘查询使用。 */
export function emptyModelPerformance(): ModelPerformanceTotals {
  return { firstTokenTotalMs: 0, firstTokenCount: 0, generationMs: 0, outputTokens: 0 };
}

/** 仅累计已结束、关联 Assistant Entry 且成功的普通模型 Span；两个指标独立筛选。 */
export function addModelPerformance(
  totals: ModelPerformanceTotals,
  span: TelemetrySpanSnapshot,
): void {
  const attributes = span.attributes;
  if (
    span.name !== "pi.model" ||
    !span.endTime ||
    span.status.code === "ERROR" ||
    typeof attributes["pi.entry.id"] !== "string" ||
    !["stop", "length", "toolUse"].includes(String(attributes["meerkat.model.finish_reason"]))
  )
    return;
  const firstTokenMs = attributes["meerkat.model.first_token_ms"];
  if (typeof firstTokenMs === "number" && Number.isFinite(firstTokenMs) && firstTokenMs >= 0) {
    totals.firstTokenTotalMs += firstTokenMs;
    totals.firstTokenCount++;
  }
  const generationMs = attributes["meerkat.model.output_ms"];
  // 旧 Trace 的 generation_* 属性按非推理口径计量，与当前口径不可混算，直接忽略。
  const outputTokens = attributes["meerkat.model.output_tokens"];
  if (
    typeof generationMs === "number" &&
    Number.isFinite(generationMs) &&
    generationMs > 0 &&
    typeof outputTokens === "number" &&
    Number.isFinite(outputTokens) &&
    outputTokens > 0
  ) {
    totals.generationMs += generationMs;
    totals.outputTokens += outputTokens;
  }
}

/** 将合并后的计量投影为会话性能；无有效样本的指标保持 null。 */
export function projectModelPerformance(totals: ModelPerformanceTotals): SessionPerformance {
  return {
    averageFirstTokenMs:
      totals.firstTokenCount > 0 ? totals.firstTokenTotalMs / totals.firstTokenCount : null,
    tokensPerSecond:
      totals.generationMs > 0 ? (totals.outputTokens * 1_000) / totals.generationMs : null,
  };
}
