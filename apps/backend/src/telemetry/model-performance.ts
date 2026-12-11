import type { SessionPerformance, TelemetrySpanSnapshot } from "@meerkat/protocol";
import { milliseconds } from "./snapshot.js";

/** 性能统计窗口：只取最近这么多次有效模型调用，避免长会话累计值被历史样本主导。 */
export const MODEL_PERFORMANCE_WINDOW = 20;

/** 单次有效模型调用的计量；两个指标独立筛选，缺失时为 null。 */
export interface ModelPerformanceSample {
  /** Span 开始时间（毫秒），仅用于窗口排序。 */
  startTimeMs: number;
  /** 首 token 延迟，包含思考、正文、工具名称与参数的首个非空输出。 */
  firstTokenMs: number | null;
  /** 供应商总输出 token，包含推理。 */
  outputTokens: number | null;
  /** 调用开始到消息结束的整次耗时（毫秒），速度分母。 */
  callMs: number | null;
}

/** 可合并的模型 Span 统计；输出耗时与总输出 token 始终来自同一批有效样本。 */
export interface ModelPerformanceTotals {
  firstTokenTotalMs: number;
  firstTokenCount: number;
  generationMs: number;
  outputTokens: number;
}

function emptyModelPerformance(): ModelPerformanceTotals {
  return { firstTokenTotalMs: 0, firstTokenCount: 0, generationMs: 0, outputTokens: 0 };
}

/**
 * 提取单个已结束、关联 Assistant Entry 且成功的普通模型 Span 计量。
 * @param span - 待判定的 Span 快照；非模型 Span、未结束、失败或未关联 Entry 时返回 null。
 * @returns 速度与首 token 各自可用的计量；`callMs` 为 Span 开始到结束的整次耗时。
 */
export function modelPerformanceSample(span: TelemetrySpanSnapshot): ModelPerformanceSample | null {
  const attributes = span.attributes;
  if (
    span.name !== "pi.model" ||
    !span.endTime ||
    span.status.code === "ERROR" ||
    typeof attributes["pi.entry.id"] !== "string" ||
    !["stop", "length", "toolUse"].includes(String(attributes["meerkat.model.finish_reason"]))
  )
    return null;
  const startTimeMs = milliseconds(span.startTime);
  const callMs = milliseconds(span.endTime) - startTimeMs;
  const firstTokenMs = attributes["meerkat.model.first_token_ms"];
  // 旧 Trace 的 generation_* 属性按非推理口径计量，与当前口径不可混算，直接忽略。
  const outputTokens = attributes["meerkat.model.output_tokens"];
  return {
    startTimeMs,
    firstTokenMs:
      typeof firstTokenMs === "number" && Number.isFinite(firstTokenMs) && firstTokenMs >= 0
        ? firstTokenMs
        : null,
    outputTokens:
      typeof outputTokens === "number" && Number.isFinite(outputTokens) && outputTokens > 0
        ? outputTokens
        : null,
    callMs: Number.isFinite(callMs) && callMs > 0 ? callMs : null,
  };
}

/**
 * 按 Span 开始时间取最近 limit 个样本并累加；样本不足时按实际数量计算。
 * @param samples - 内存与落盘的有效样本，可重复传入，排序与截断在此统一完成。
 * @param limit - 窗口大小；非正数时不计入任何样本。
 * @returns 两个指标各自独立的累加结果，供 `projectModelPerformance` 投影。
 */
export function recentModelPerformance(
  samples: readonly ModelPerformanceSample[],
  limit: number,
): ModelPerformanceTotals {
  const totals = emptyModelPerformance();
  const recent = [...samples]
    .sort((a, b) => b.startTimeMs - a.startTimeMs)
    .slice(0, Math.max(0, limit));
  for (const sample of recent) {
    if (sample.firstTokenMs !== null) {
      totals.firstTokenTotalMs += sample.firstTokenMs;
      totals.firstTokenCount++;
    }
    if (sample.outputTokens !== null && sample.callMs !== null) {
      totals.generationMs += sample.callMs;
      totals.outputTokens += sample.outputTokens;
    }
  }
  return totals;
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
