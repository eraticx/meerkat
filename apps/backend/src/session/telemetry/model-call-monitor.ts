import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

/** 普通回复模型流的临时计量；只交给 Trace，不独立持久化。 */
export interface ModelCallMeasurement {
  succeeded: boolean;
  firstTokenMs: number | null;
  /** 首个输出（含思考、正文与工具调用）到消息结束的耗时；无首段边界时为 null，仅作诊断观测，不参与速度样本筛选。 */
  outputMs: number | null;
  /** 本次调用的供应商总输出 token，包含推理；调用成功且用量为正时提供，不依赖推理用量明细。 */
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
   * 首段边界取思考、正文、工具名称或参数的首个非空输出，用于首 token 延迟与首段输出耗时；
   * 输出 token 不依赖该边界，调用成功且用量为正即可记录。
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
    // 输出用量缺失或非正时保持 null；不再按首段输出窗口长短丢弃样本。
    const measured = succeeded && Number.isFinite(output) && output > 0;
    const value: ModelCallMeasurement = {
      succeeded,
      firstTokenMs:
        succeeded && firstTokenAt !== null ? Math.max(0, firstTokenAt - this.startedAt) : null,
      outputMs: succeeded && firstTokenAt !== null ? Math.max(0, endedAt - firstTokenAt) : null,
      outputTokens: measured ? output : null,
    };
    this.startedAt = null;
    this.firstTokenAt = null;
    return value;
  }
}
