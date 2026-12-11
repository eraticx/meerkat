import { randomUUID } from "node:crypto";
import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Context,
  type TimeInput,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { AlwaysOnSampler, TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";
import type {
  ListSessionTracesResponse,
  SessionTrace,
  SessionPerformance,
  TelemetrySpanSnapshot,
  TraceAttributes,
  TraceSpan,
  TelemetryStatus,
} from "@meerkat/protocol";
import { ApiServiceError } from "../server/errors.js";
import { LocalSpanExporter } from "./local-exporter.js";
import { LocalSpanProcessor } from "./span-processor.js";
import { TelemetryStorageClient } from "./storage-client.js";
import { milliseconds, prepareAttributes, spanKey } from "./snapshot.js";
import type { Boundary, StoredPage, StoredTrace } from "./storage-protocol.js";
import {
  MODEL_PERFORMANCE_WINDOW,
  modelPerformanceSample,
  projectModelPerformance,
  recentModelPerformance,
  type ModelPerformanceSample,
} from "./model-performance.js";

/** Backend 内部轻量句柄；公开协议不暴露 SDK 类型，调用失败不改变业务结果。 */
export interface TelemetrySpanHandle {
  readonly context: Context;
  run<T>(operation: () => T): T;
  setAttributes(attributes: TraceAttributes): void;
  addEvent(name: string, attributes?: TraceAttributes): void;
  end(status?: "UNSET" | "ERROR", errorCode?: string, time?: TimeInput): void;
}
const noop: TelemetrySpanHandle = {
  context: ROOT_CONTEXT,
  run: (operation) => operation(),
  setAttributes: () => {},
  addEvent: () => {},
  end: () => {},
};

/** 显式装配 OTel、独立存储和查询；采集关闭或存储故障不影响 Pi 生命周期。 */
export class TelemetryService {
  private readonly contexts = new AsyncLocalStorageContextManager().enable();
  private readonly storage: TelemetryStorageClient;
  private readonly processor: LocalSpanProcessor;
  private readonly provider: TracerProvider;
  private closed = false;
  private readers = 0;

  public constructor(
    private readonly options: {
      file: string;
      enabled: boolean;
      historyDays: number;
      diagnostic: (code: string) => void;
    },
  ) {
    const diagnostic = (code: string) => {
      try {
        options.diagnostic(code);
      } catch {
        /* 诊断失败不影响业务。 */
      }
    };
    this.storage = new TelemetryStorageClient(options, diagnostic);
    this.processor = new LocalSpanProcessor(new LocalSpanExporter(this.storage), diagnostic);
    this.provider = new TracerProvider({
      resource: resourceFromAttributes({
        "service.name": "meerkat-backend",
        "service.instance.id": randomUUID(),
      }),
      sampler: new AlwaysOnSampler(),
      spanProcessors: [this.processor],
      forceFlushTimeoutMillis: 3_000,
      spanLimits: {
        attributeCountLimit: 64,
        attributeValueLengthLimit: 512,
        eventCountLimit: 64,
        linkCountLimit: 32,
        attributePerEventCountLimit: 64,
        attributePerLinkCountLimit: 64,
      },
    });
  }

  /** 延迟打开独立观测库；格式或存储错误仅体现在 status 中。 */
  public start(): Promise<void> {
    return this.storage.start();
  }
  public status(): TelemetryStatus {
    return {
      enabled: this.options.enabled,
      storage: this.storage.state,
      reasonCode: this.storage.reasonCode,
      queueSpans: this.processor.size,
      queueBytes: this.processor.bytes,
      droppedSpans: this.processor.dropped,
      droppedActiveSpans: this.processor.droppedActive,
    };
  }

  /** 在实例独享的异步上下文创建 Span；parent=null 明确开始新的操作 Trace。 */
  public startSpan(
    name: string,
    options: {
      parent?: TelemetrySpanHandle | null;
      kind?: "INTERNAL" | "CLIENT";
      attributes?: TraceAttributes;
    } = {},
  ): TelemetrySpanHandle {
    if (!this.options.enabled || this.closed) return noop;
    try {
      const parent =
        options.parent === null
          ? ROOT_CONTEXT
          : (options.parent?.context ?? this.contexts.active());
      const safe = prepareAttributes(options.attributes ?? {});
      const span = this.provider.getTracer("meerkat.backend").startSpan(
        name,
        {
          kind: SpanKind[options.kind ?? "INTERNAL"],
          attributes: safe.attributes,
        },
        parent,
      );
      const context = trace.setSpan(parent, span),
        readable = span as unknown as ReadableSpan;
      this.processor.changed(readable, safe.dropped);
      let ended = false;
      return {
        context,
        run: (operation) => this.contexts.with(context, operation),
        setAttributes: (attributes) => {
          if (ended) return;
          try {
            const safe = prepareAttributes(attributes);
            span.setAttributes(safe.attributes);
            this.processor.changed(readable, safe.dropped);
          } catch {
            this.processor.dropped++;
          }
        },
        addEvent: (event, attributes = {}) => {
          if (ended) return;
          try {
            const safe = prepareAttributes(attributes);
            span.addEvent(event, safe.attributes);
            this.processor.changed(readable, safe.dropped);
          } catch {
            this.processor.dropped++;
          }
        },
        end: (status = "UNSET", code, time) => {
          if (ended) return;
          ended = true;
          try {
            if (status === "ERROR")
              span.setStatus({ code: SpanStatusCode.ERROR, ...(code ? { message: code } : {}) });
            if (code) span.setAttribute("meerkat.error.code", code);
            span.end(time);
          } catch {
            this.processor.dropped++;
          }
        },
      };
    } catch {
      this.processor.dropped++;
      return noop;
    }
  }

  /** 返回最新优先的有界会话页，活动/待提交/落盘记录按标识去重。 */
  public listSessionTraces(sessionId: string, cursor?: string): Promise<ListSessionTracesResponse> {
    return this.read(async () => {
      const limit = 20;
      const before = decodeCursor(cursor, `session:${sessionId}`);
      const memory = this.sessionViews(sessionId),
        grouped = group(memory);
      const stored = await this.storage
        .request<StoredTrace[]>({
          method: "list",
          sessionId,
          before,
          limit,
          memoryTraceIds: [...grouped.keys()],
        })
        .catch(() => []);
      const candidates = new Map(stored.map((item) => [item.traceId, item.startTime]));
      for (const [id, spans] of grouped)
        candidates.set(
          id,
          Math.min(
            candidates.get(id) ?? Infinity,
            ...spans.map((span) => milliseconds(span.startTime)),
          ),
        );
      const rows = [...candidates]
        .filter(
          ([id, time]) => !before || time < before[0] || (time === before[0] && id < before[1]),
        )
        .sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]));
      const selected = rows.slice(0, limit),
        traces: SessionTrace[] = [];
      // 顺序读取避免列表轮询占满 Worker RPC，单次最多 20 个 Trace。
      for (const [id] of selected) {
        const result = await this.tracePage(sessionId, id, null, 50, memory);
        if (result) traces.push(result);
      }
      const last = selected.at(-1);
      return {
        traces,
        nextCursor:
          rows.length > limit && last
            ? encodeCursor(`session:${sessionId}`, [last[1], last[0]])
            : null,
        telemetry: this.status(),
      };
    });
  }

  /** 单个 Trace 的步骤按时间及 Span ID 分页，游标绑定 Session 与 Trace。 */
  public getSessionTrace(
    sessionId: string,
    traceId: string,
    cursor?: string,
  ): Promise<SessionTrace | null> {
    return this.read(() =>
      this.tracePage(
        sessionId,
        traceId,
        decodeCursor(cursor, `trace:${sessionId}:${traceId}`),
        100,
        this.sessionViews(sessionId),
      ),
    );
  }

  /**
   * 按会话取最近窗口内的有效模型调用，合并内存与落盘样本并按 Span 身份去重，不受步骤分页影响。
   * 存储不可用时仅使用内存样本；关闭采集仍可统计尚未过期的历史，无样本返回 null。
   */
  public async getSessionPerformance(sessionId: string): Promise<SessionPerformance> {
    const memory = this.processor
      .completedViews()
      .filter(
        (span) => span.attributes["meerkat.session.id"] === sessionId && span.name === "pi.model",
      );
    const samples = memory
      .map(modelPerformanceSample)
      .filter((sample): sample is ModelPerformanceSample => sample !== null);
    const stored = await this.storage
      .request<ModelPerformanceSample[]>({
        method: "performance",
        sessionId,
        limit: MODEL_PERFORMANCE_WINDOW,
        memoryKeys: memory.map(spanKey),
      })
      .catch((): ModelPerformanceSample[] => []);
    return projectModelPerformance(
      recentModelPerformance([...samples, ...stored], MODEL_PERFORMANCE_WINDOW),
    );
  }

  /** 内容接口只获取属于当前会话的引用；消息正文仍由 Pi 权威记录提供。 */
  public getContentReference(
    sessionId: string,
    traceId: string,
    spanId: string,
  ): Promise<TraceAttributes | null> {
    return this.read(async () => {
      const memory = this.sessionViews(sessionId).find(
        (span) => span.context.traceId === traceId && span.context.spanId === spanId,
      );
      if (memory) return memory.attributes;
      return this.storage
        .request<TraceAttributes | null>({ method: "reference", sessionId, traceId, spanId })
        .catch(() => null);
    });
  }

  /** 业务先停止，再限时刷新观察并回收 Worker 与异步上下文。 */
  public async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.provider.shutdown();
    } finally {
      await this.storage.close();
      this.contexts.disable();
    }
  }

  private sessionViews(sessionId: string): TelemetrySpanSnapshot[] {
    return this.processor
      .views()
      .filter((span) => span.attributes["meerkat.session.id"] === sessionId);
  }
  private async read<T>(operation: () => Promise<T>): Promise<T> {
    if (this.readers >= 4)
      throw new ApiServiceError("INVALID_REQUEST", "执行记录查询繁忙，请稍后重试。");
    this.readers++;
    try {
      return await operation();
    } finally {
      this.readers--;
    }
  }
  private async tracePage(
    sessionId: string,
    traceId: string,
    after: Boundary | null,
    limit: number,
    memory: TelemetrySpanSnapshot[],
  ): Promise<SessionTrace | null> {
    const live = memory.filter((span) => span.context.traceId === traceId);
    const persisted = await this.storage
      .request<StoredPage>({
        method: "trace",
        sessionId,
        traceId,
        after,
        limit,
        memoryKeys: live.map(spanKey),
      })
      .catch((): StoredPage => ({ summary: null, spans: [], knownKeys: [] }));
    if (!persisted.summary && !live.length) return null;
    const known = new Set(persisted.knownKeys),
      values = new Map(live.map((span) => [spanKey(span), span]));
    for (const span of persisted.spans) values.set(spanKey(span), span);
    const sorted = [...values.values()]
      .filter(
        (span) =>
          !after ||
          milliseconds(span.startTime) > after[0] ||
          (milliseconds(span.startTime) === after[0] && span.context.spanId > after[1]),
      )
      .sort(
        (a, b) =>
          milliseconds(a.startTime) - milliseconds(b.startTime) ||
          a.context.spanId.localeCompare(b.context.spanId),
      );
    const selected = sorted.slice(0, limit),
      last = selected.at(-1),
      summary = persisted.summary;
    const root = [...persisted.spans, ...live.filter((span) => !known.has(spanKey(span)))].find(
      (span) => !span.parentContext,
    );
    const active = live.some((span) => span.endTime === null && !known.has(spanKey(span)));
    const minStart = Math.min(
      summary?.startTime ?? Infinity,
      ...live.map((span) => milliseconds(span.startTime)),
    );
    const maxEnd = Math.max(
      summary?.endTime ?? 0,
      ...live.map((span) => (span.endTime ? milliseconds(span.endTime) : 0)),
    );
    const first = root ?? live[0] ?? persisted.spans[0];
    return {
      traceId,
      sessionId,
      rootSpanId: root?.context.spanId ?? summary?.rootSpanId ?? null,
      operation: String(first?.attributes["meerkat.session.operation"] ?? "unknown"),
      startTime: new Date(minStart).toISOString(),
      endTime: active ? null : new Date(maxEnd).toISOString(),
      active,
      spanCount:
        (summary?.spanCount ?? 0) + live.filter((span) => !known.has(spanKey(span))).length,
      errorCount:
        (summary?.errorCount ?? 0) +
        live.filter((span) => !known.has(spanKey(span)) && span.status.code === "ERROR").length,
      modelCount:
        (summary?.modelCount ?? 0) +
        live.filter((span) => !known.has(spanKey(span)) && span.name === "pi.model").length,
      toolCount:
        (summary?.toolCount ?? 0) +
        live.filter((span) => !known.has(spanKey(span)) && span.name.startsWith("tool.")).length,
      integrity: "unknown",
      spans: selected.map(projectSpan),
      nextSpanCursor:
        sorted.length > limit && last
          ? encodeCursor(`trace:${sessionId}:${traceId}`, [
              milliseconds(last.startTime),
              last.context.spanId,
            ])
          : null,
    };
  }
}

/** 活动 Span 按当前时间投影非负耗时，结束后保留 SDK 记录的精确耗时。 */
function projectSpan(span: TelemetrySpanSnapshot): TraceSpan {
  return {
    traceId: span.context.traceId,
    spanId: span.context.spanId,
    parentSpanId: span.parentContext?.spanId ?? null,
    traceFlags: span.context.traceFlags,
    ...(span.context.traceState ? { traceState: span.context.traceState } : {}),
    name: span.name,
    kind: span.kind,
    status: span.status,
    startTime: new Date(milliseconds(span.startTime)).toISOString(),
    endTime: span.endTime ? new Date(milliseconds(span.endTime)).toISOString() : null,
    durationMs: span.endTime
      ? milliseconds(span.duration)
      : Math.max(0, Date.now() - milliseconds(span.startTime)),
    resource: span.resource,
    scope: span.scope,
    attributes: span.attributes,
    events: span.events.map((event) => ({
      name: event.name,
      timestamp: new Date(milliseconds(event.time)).toISOString(),
      attributes: event.attributes,
      droppedAttributesCount: event.droppedAttributesCount,
    })),
    links: span.links,
    dropped: span.dropped,
    localDropped: span.localDropped,
  };
}
function group(spans: TelemetrySpanSnapshot[]): Map<string, TelemetrySpanSnapshot[]> {
  const result = new Map<string, TelemetrySpanSnapshot[]>();
  for (const span of spans) {
    const id = span.context.traceId,
      items = result.get(id) ?? [];
    items.push(span);
    result.set(id, items);
  }
  return result;
}
function encodeCursor(scope: string, boundary: Boundary): string {
  return Buffer.from(JSON.stringify({ scope, boundary })).toString("base64url");
}
function decodeCursor(cursor: string | undefined, scope: string): Boundary | null {
  if (!cursor) return null;
  try {
    if (cursor.length > 1024) throw new Error();
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      scope: unknown;
      boundary: unknown;
    };
    if (
      value.scope !== scope ||
      !Array.isArray(value.boundary) ||
      value.boundary.length !== 2 ||
      typeof value.boundary[0] !== "number" ||
      !Number.isFinite(value.boundary[0]) ||
      typeof value.boundary[1] !== "string" ||
      !/^[a-f0-9]{16}(?:[a-f0-9]{16})?$/.test(value.boundary[1])
    )
      throw new Error();
    return value.boundary as Boundary;
  } catch {
    throw new ApiServiceError("INVALID_REQUEST", "执行记录分页游标无效，请刷新后重试。");
  }
}
