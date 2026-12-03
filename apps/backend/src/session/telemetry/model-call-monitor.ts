import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

// 短于 100ms 的输出流容易受批量投递和本地调度影响，不作为速度样本。
const MIN_OUTPUT_STREAM_MS = 100;

/** 普通回复模型流的临时计量；只交给 Trace，不独立持久化。 */
export interface ModelCallMeasurement {
  succeeded: boolean;
  firstTokenMs: number | null;
  /** 首个输出（含思考、正文与工具调用）到消息结束的耗时；不可靠样本为 null。 */
  outputMs: number | null;
  /** 与输出耗时对应的供应商总输出 token，包含推理；不依赖推理用量明细。 */
  outputTokens: number | null;
}

/** 仅计量普通回复实际模型调用；压缩和辅助标题请求不进入此入口。 */
export class ModelCallMonitor {
  private startedAt: number | null = null;
  private firstTokenAt: number | null = null;

  /** 从实际流调用开始计时，重置上一调用的首 token 时间。 */
  public start(): void {
    this.startedAt = performance.now();
    this.firstTokenAt = null;
  }

  /**
   * 首 token 延迟与输出速度共用同一个首段边界：思考、正文、工具名称或参数的首个非空输出。
   * @returns 消息结束时返回本次调用计量；其余事件返回 undefined。
   */
  public accept(event: AgentSessionEvent): ModelCallMeasurement | undefined {
    if (event.type === "message_update" && this.startedAt !== null) {
      const delta = event.assistantMessageEvent;
      // 工具名称本身也是模型输出；参数可能只在结束时一次性返回。
      const toolBlock =
        delta.type === "toolcall_start" || delta.type === "toolcall_end"
          ? delta.partial.content[delta.contentIndex]
          : undefined;
      const toolBoundary = toolBlock?.type === "toolCall" && toolBlock.name.length > 0;
      if (
        ((delta.type === "text_delta" ||
          delta.type === "thinking_delta" ||
          delta.type === "toolcall_delta") &&
          delta.delta.length > 0) ||
        toolBoundary
      )
        this.firstTokenAt ??= performance.now();
    }
    if (
      event.type !== "message_end" ||
      event.message.role !== "assistant" ||
      this.startedAt === null
    )
      return;
    const endedAt = performance.now(),
      succeeded = ["stop", "length", "toolUse"].includes(event.message.stopReason);
    const { output } = event.message.usage;
    const firstTokenAt = this.firstTokenAt;
    const measurable =
      succeeded &&
      firstTokenAt !== null &&
      endedAt - firstTokenAt >= MIN_OUTPUT_STREAM_MS &&
      Number.isFinite(output) &&
      output > 0;
    const value: ModelCallMeasurement = {
      succeeded,
      firstTokenMs:
        succeeded && firstTokenAt !== null ? Math.max(0, firstTokenAt - this.startedAt) : null,
      outputMs: measurable ? endedAt - firstTokenAt : null,
      outputTokens: measurable ? output : null,
    };
    this.startedAt = null;
    this.firstTokenAt = null;
    return value;
  }
}
