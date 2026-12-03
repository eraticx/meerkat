import { ExportResultCode } from "@opentelemetry/core";
import type { ReadableSpan, Span, SpanExporter, SpanProcessor } from "@opentelemetry/sdk-trace";
import type { TelemetrySpanSnapshot } from "@meerkat/protocol";
import { MAX_BUFFER_BYTES, MAX_SPAN_BYTES, readable, snapshot } from "./snapshot.js";

interface QueuedSpan {
  value: TelemetrySpanSnapshot;
  bytes: number;
}

/** 单一有界批处理队列；在途批次共用数量和序列化字节预算，SDK 回调不执行 I/O。 */
export class LocalSpanProcessor implements SpanProcessor {
  private readonly active = new Map<string, { span: ReadableSpan; bytes: number }>();
  private readonly attributeDrops = new WeakMap<ReadableSpan, number>();
  private activeBytes = 0;
  private readonly queue: QueuedSpan[] = [];
  private flight: QueuedSpan[] = [];
  private writing: Promise<void> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private closing = false;
  public bytes = 0;
  public dropped = 0;
  public droppedActive = 0;
  public constructor(
    private readonly exporter: SpanExporter,
    private readonly diagnostic: (code: string) => void,
  ) {}
  public get size(): number {
    return this.queue.length + this.flight.length;
  }

  public onStart(span: Span): void {
    try {
      const bytes = Buffer.byteLength(JSON.stringify(snapshot(span)));
      if (
        this.closing ||
        this.active.size >= 1024 ||
        this.activeBytes + bytes > MAX_BUFFER_BYTES ||
        bytes > MAX_SPAN_BYTES
      ) {
        this.droppedActive++;
        return;
      }
      this.active.set(`${span.spanContext().traceId}:${span.spanContext().spanId}`, {
        span,
        bytes,
      });
      this.activeBytes += bytes;
    } catch {
      this.droppedActive++;
    }
  }

  /** SDK 前裁剪的计数保留到最终快照；更新后重新核对活动内存预算。 */
  public changed(span: ReadableSpan, dropped = 0): void {
    this.attributeDrops.set(span, (this.attributeDrops.get(span) ?? 0) + dropped);
    const key = `${span.spanContext().traceId}:${span.spanContext().spanId}`,
      entry = this.active.get(key);
    if (!entry) return;
    try {
      const bytes = Buffer.byteLength(
        JSON.stringify(snapshot(span, this.attributeDrops.get(span))),
      );
      this.activeBytes -= entry.bytes;
      if (bytes > MAX_SPAN_BYTES || this.activeBytes + bytes > MAX_BUFFER_BYTES) {
        this.active.delete(key);
        this.droppedActive++;
      } else {
        entry.bytes = bytes;
        this.activeBytes += bytes;
      }
    } catch {
      this.activeBytes -= entry.bytes;
      this.active.delete(key);
      this.droppedActive++;
    }
  }

  public onEnd(span: ReadableSpan): void {
    const key = `${span.spanContext().traceId}:${span.spanContext().spanId}`,
      entry = this.active.get(key);
    if (entry) {
      this.activeBytes -= entry.bytes;
      this.active.delete(key);
    }
    try {
      const value = snapshot(span, this.attributeDrops.get(span)),
        bytes = Buffer.byteLength(JSON.stringify(value));
      if (
        this.closing ||
        bytes > MAX_SPAN_BYTES ||
        this.size >= 2048 ||
        this.bytes + bytes > MAX_BUFFER_BYTES
      ) {
        this.dropped++;
        this.diagnostic("TELEMETRY_QUEUE_FULL");
        return;
      }
      freeze(value);
      this.queue.push({ value, bytes });
      this.bytes += bytes;
      if (this.queue.length >= 128)
        queueMicrotask(() => {
          void this.pump();
        });
      else if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = undefined;
          void this.pump();
        }, 1_000);
        this.timer.unref();
      }
    } catch {
      this.dropped++;
      this.diagnostic("TELEMETRY_SNAPSHOT_FAILED");
    }
  }

  /** 查询合并活动、待提交和在途副本；提交确认前不会从界面消失。 */
  public views(): TelemetrySpanSnapshot[] {
    const values: TelemetrySpanSnapshot[] = [];
    for (const { span } of this.active.values()) {
      this.changed(span);
      if (this.active.has(`${span.spanContext().traceId}:${span.spanContext().spanId}`)) {
        try {
          values.push(snapshot(span, this.attributeDrops.get(span)));
        } catch {
          /* 单条缺失保持可解释。 */
        }
      }
    }
    values.push(...this.queue.map(({ value }) => value), ...this.flight.map(({ value }) => value));
    return values;
  }

  /** Returns bounded immutable completed samples without cloning unrelated active Span snapshots. */
  public completedViews(): TelemetrySpanSnapshot[] {
    return [...this.queue, ...this.flight].map(({ value }) => value);
  }

  private pump(): Promise<void> {
    if (this.writing) return this.writing;
    if (!this.queue.length) return Promise.resolve();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const batch = (this.flight = this.queue.splice(0, 128));
    this.writing = new Promise<void>((resolve) => {
      let done = false;
      const finish = (failed: boolean) => {
        if (done) return;
        done = true;
        if (failed) {
          this.dropped += batch.length;
          this.diagnostic("TELEMETRY_EXPORT_FAILED");
        }
        this.bytes -= batch.reduce((sum, item) => sum + item.bytes, 0);
        this.flight = [];
        resolve();
      };
      try {
        this.exporter.export(
          batch.map(({ value }) => readable(value)),
          (result) => finish(result.code !== ExportResultCode.SUCCESS),
        );
      } catch {
        finish(true);
      }
    }).finally(() => {
      this.writing = undefined;
      if (this.queue.length && !this.closing)
        queueMicrotask(() => {
          void this.pump();
        });
    });
    return this.writing;
  }

  /** 限时刷新，仅等待已接纳结束记录，不为活动 Span 补造终态。 */
  public async forceFlush(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        (async () => {
          while (this.queue.length || this.writing) await (this.writing ?? this.pump());
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("TELEMETRY_FLUSH_TIMEOUT")), 3_000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  public async shutdown(): Promise<void> {
    this.closing = true;
    try {
      await this.forceFlush();
    } catch {
      this.diagnostic("TELEMETRY_FLUSH_TIMEOUT");
    } finally {
      if (this.timer) clearTimeout(this.timer);
      this.dropped += this.queue.length;
      this.bytes -= this.queue.reduce((sum, item) => sum + item.bytes, 0);
      this.queue.length = 0;
      this.active.clear();
      this.activeBytes = 0;
      await this.exporter.shutdown();
    }
  }
}

function freeze(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freeze(child);
  Object.freeze(value);
}
