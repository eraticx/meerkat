import {
  createTraceState,
  SpanKind,
  SpanStatusCode,
  type Attributes,
  type SpanContext,
} from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import type { TelemetryContext, TelemetrySpanSnapshot, TraceAttributes } from "@meerkat/protocol";

export const MAX_SPAN_BYTES = 32 * 1024;
export const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const resourceKeys = new Set(["service.name", "service.version", "service.instance.id"]);
const sensitiveKey =
  /api[_-]?key|authorization|credential|password|secret|access[_-]?token|refresh[_-]?token|raw[_-]?response|prompt|message|content|body|query|(?:^|[._-])(?:args|arguments|command|stack)(?:$|[._-])/iu;
const privatePath =
  /(?:~?\/(?:[^/\s"'`]+\/)+[^\s"'`]*|[A-Za-z]:[\\/][^\s"'`]+|\\\\[^\s"'`]+|~\/[^\s"'`]+)/gu;
const sensitiveValues = [
  [/https?:\/\/[^\s"'<>]+/giu, "[url]"],
  [/\b(Bearer|Basic)\s+[^\s,;]+/giu, "$1 [redacted]"],
  [
    /(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password)["']?\s*[:=]\s*["']?[^\s,;"']+/giu,
    "$1=[redacted]",
  ],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, "[redacted]"],
  [/\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}/gu, "[redacted]"],
] as const;

/** Removes sensitive values and bounds attributes before SDK snapshots are persisted. */
export function prepareAttributes(input: Attributes | TraceAttributes): {
  attributes: TraceAttributes;
  dropped: number;
} {
  return clean(input);
}

function clean(
  input: Attributes,
  keys?: Set<string>,
): { attributes: TraceAttributes; dropped: number } {
  const attributes: TraceAttributes = {};
  let dropped = 0,
    usedBytes = 0;
  for (const [key, value] of Object.entries(input)) {
    if (
      key.length > 128 ||
      key === "__proto__" ||
      sensitiveKey.test(key) ||
      sanitizeAttributeString(key) !== key ||
      (keys && !keys.has(key)) ||
      Object.keys(attributes).length >= 64
    ) {
      dropped++;
      continue;
    }
    let safe: TraceAttributes[string] | undefined;
    if (typeof value === "string") {
      safe = sanitizeAttributeString(value);
      if (safe !== value) dropped++;
    } else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))
      safe = value;
    else if (Array.isArray(value) && value.length <= 32) {
      if (value.every((item) => typeof item === "string")) {
        safe = value.map(sanitizeAttributeString);
        if (safe.some((item, index) => item !== value[index])) dropped++;
      } else if (value.every((item) => typeof item === "number" && Number.isFinite(item)))
        safe = value as number[];
      else if (value.every((item) => typeof item === "boolean")) safe = value as boolean[];
    }
    if (safe === undefined) {
      dropped++;
      continue;
    }
    const bytes = Buffer.byteLength(JSON.stringify(safe)) + Buffer.byteLength(key) + 4;
    if (usedBytes + bytes > 8 * 1024) {
      dropped++;
      continue;
    }
    attributes[key] = safe;
    usedBytes += bytes;
  }
  return { attributes, dropped };
}

function sanitizeAttributeString(value: string): string {
  let safe = value;
  for (const [pattern, replacement] of sensitiveValues) safe = safe.replace(pattern, replacement);
  return safe.replace(privatePath, "[path]").slice(0, 512);
}

/** 将 SDK 上下文转换为无 SDK 依赖的契约，保留传播标志与可选 tracestate。 */
export function contextData(value: SpanContext): TelemetryContext {
  return {
    traceId: value.traceId,
    spanId: value.spanId,
    traceFlags: value.traceFlags,
    ...(value.traceState ? { traceState: value.traceState.serialize() } : {}),
    ...(value.isRemote === undefined ? {} : { isRemote: value.isRemote }),
  };
}

/** 复制受限只读快照；活动 Span 耗时以零占位，终态保留 SDK 精度，不修改 SDK Span。 */
export function snapshot(span: ReadableSpan, attributeDrops = 0): TelemetrySpanSnapshot {
  const attrs = prepareAttributes(span.attributes);
  const resource = clean(span.resource.attributes, resourceKeys);
  const value: TelemetrySpanSnapshot = {
    version: 1,
    context: contextData(span.spanContext()),
    parentContext: span.parentSpanContext ? contextData(span.parentSpanContext) : null,
    name: span.name,
    kind: SpanKind[span.kind] as TelemetrySpanSnapshot["kind"],
    status: {
      code:
        span.status.code === SpanStatusCode.ERROR
          ? "ERROR"
          : span.status.code === SpanStatusCode.OK
            ? "OK"
            : "UNSET",
      ...(span.status.message && /^[A-Z][A-Z0-9_]{0,63}$/.test(span.status.message)
        ? { message: span.status.message }
        : {}),
    },
    startTime: [...span.startTime],
    endTime: span.ended ? [...span.endTime] : null,
    // SDK 对未结束 Span 使用 [-1, -1]；进行中由 endTime=null 表达，不向契约传递负数。
    duration: span.ended ? [...span.duration] : [0, 0],
    attributes: attrs.attributes,
    resource: {
      attributes: resource.attributes,
      ...(span.resource.schemaUrl ? { schemaUrl: span.resource.schemaUrl } : {}),
    },
    scope: {
      name: span.instrumentationScope.name,
      attributes: {},
      ...(span.instrumentationScope.version ? { version: span.instrumentationScope.version } : {}),
      ...(span.instrumentationScope.schemaUrl
        ? { schemaUrl: span.instrumentationScope.schemaUrl }
        : {}),
    },
    events: [],
    links: [],
    dropped: {
      attributes: span.droppedAttributesCount,
      events: span.droppedEventsCount,
      links: span.droppedLinksCount,
    },
    localDropped: {
      attributes: attrs.dropped + attributeDrops + resource.dropped,
      events: 0,
      links: 0,
    },
  };
  // 逐项扣减预算，SDK 回调不反复序列化整个快照。预留计数字段变化的空间。
  let remaining = MAX_SPAN_BYTES - Buffer.byteLength(JSON.stringify(value)) - 256;
  for (const event of span.events.slice(0, 64)) {
    const safe = prepareAttributes(event.attributes ?? {});
    const item = {
      name: event.name.slice(0, 128),
      time: [...event.time] as [number, number],
      attributes: safe.attributes,
      droppedAttributesCount: event.droppedAttributesCount ?? 0,
    };
    const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > remaining) break;
    value.events.push(item);
    remaining -= bytes;
    value.localDropped.attributes += safe.dropped;
  }
  for (const link of span.links.slice(0, 32)) {
    const safe = prepareAttributes(link.attributes ?? {});
    const item = {
      context: contextData(link.context),
      attributes: safe.attributes,
      droppedAttributesCount: link.droppedAttributesCount ?? 0,
    };
    const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > remaining) break;
    value.links.push(item);
    remaining -= bytes;
    value.localDropped.attributes += safe.dropped;
  }
  value.localDropped.events = span.events.length - value.events.length;
  value.localDropped.links = span.links.length - value.links.length;
  return value;
}

/** 毫秒仅作为查询投影；不会回写原始时间。 */
export function milliseconds(time: readonly [number, number]): number {
  return time[0] * 1000 + time[1] / 1e6;
}
export function spanKey(span: TelemetrySpanSnapshot): string {
  return `${span.context.traceId}:${span.context.spanId}`;
}

/** 已结束快照的标准 ReadableSpan 适配，不创建或重新打开 SDK Span。 */
export function readable(value: TelemetrySpanSnapshot): ReadableSpan {
  const sdkContext = (ctx: TelemetryContext): SpanContext => ({
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    traceFlags: ctx.traceFlags,
    ...(ctx.traceState ? { traceState: createTraceState(ctx.traceState) } : {}),
    ...(ctx.isRemote === undefined ? {} : { isRemote: ctx.isRemote }),
  });
  const result: ReadableSpan = {
    spanContext: () => sdkContext(value.context),
    ...(value.parentContext ? { parentSpanContext: sdkContext(value.parentContext) } : {}),
    name: value.name,
    kind: SpanKind[value.kind],
    status: {
      code: SpanStatusCode[value.status.code],
      ...(value.status.message ? { message: value.status.message } : {}),
    },
    startTime: value.startTime,
    endTime: value.endTime ?? [0, 0],
    duration: value.duration,
    ended: value.endTime !== null,
    attributes: value.attributes,
    events: value.events.map((event) => ({ ...event })),
    links: value.links.map((link) => ({ ...link, context: sdkContext(link.context) })),
    resource: resourceFromAttributes(
      value.resource.attributes,
      value.resource.schemaUrl ? { schemaUrl: value.resource.schemaUrl } : {},
    ),
    instrumentationScope: {
      name: value.scope.name,
      ...(value.scope.version ? { version: value.scope.version } : {}),
      ...(value.scope.schemaUrl ? { schemaUrl: value.scope.schemaUrl } : {}),
    },
    droppedAttributesCount: value.dropped.attributes,
    droppedEventsCount: value.dropped.events,
    droppedLinksCount: value.dropped.links,
  };
  serialized.set(result, value);
  return result;
}

/** 入队快照不再修改；本地 Exporter 复用同一副本，避免重复裁剪丢失计数。 */
export function exportedSnapshot(span: ReadableSpan): TelemetrySpanSnapshot {
  return serialized.get(span) ?? snapshot(span);
}
const serialized = new WeakMap<ReadableSpan, TelemetrySpanSnapshot>();
