import { z } from "zod";

import { piJsonValueSchema } from "./pi-wire.js";

/** OTel 标识使用非零、小写十六进制编码，不承担业务身份或授权语义。 */
export const traceIdSchema = z
  .string()
  .regex(/^[0-9a-f]{32}$/)
  .refine((id) => !/^0+$/.test(id));
export const spanIdSchema = z
  .string()
  .regex(/^[0-9a-f]{16}$/)
  .refine((id) => !/^0+$/.test(id));
const attributeValueSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.array(z.string()),
  z.array(z.number().finite()),
  z.array(z.boolean()),
]);

/** 标准属性只接受有限标量及同类型数组；未知计量省略，不能补零。 */
export const traceAttributesSchema = z.record(z.string(), attributeValueSchema);
export type TraceAttributes = z.infer<typeof traceAttributesSchema>;

/** SDK 原始时间二元组，避免 Unix 纳秒经过 JavaScript number 丢失精度。 */
export const telemetryTimeSchema = z.tuple([
  z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  z.number().int().min(0).max(999_999_999),
]);
export type TelemetryTime = z.infer<typeof telemetryTimeSchema>;
const kindSchema = z.enum(["INTERNAL", "SERVER", "CLIENT", "PRODUCER", "CONSUMER"]);
const statusSchema = z
  .object({
    code: z.enum(["UNSET", "OK", "ERROR"]),
    message: z.string().optional(),
  })
  .strict();
const contextSchema = z
  .object({
    traceId: traceIdSchema,
    spanId: spanIdSchema,
    traceFlags: z.number().int().min(0).max(255),
    traceState: z.string().max(512).optional(),
    isRemote: z.boolean().optional(),
  })
  .strict();
export type TelemetryContext = z.infer<typeof contextSchema>;
const resourceSchema = z
  .object({
    attributes: traceAttributesSchema,
    schemaUrl: z.string().optional(),
    droppedAttributesCount: z.number().int().nonnegative().optional(),
  })
  .strict();
const scopeSchema = resourceSchema.extend({ name: z.string(), version: z.string().optional() });
const droppedSchema = z
  .object({
    attributes: z.number().int().nonnegative(),
    events: z.number().int().nonnegative(),
    links: z.number().int().nonnegative(),
  })
  .strict();
const eventSchema = z
  .object({
    name: z.string(),
    time: telemetryTimeSchema,
    attributes: traceAttributesSchema,
    droppedAttributesCount: z.number().int().nonnegative(),
  })
  .strict();
const linkSchema = z
  .object({
    context: contextSchema,
    attributes: traceAttributesSchema,
    droppedAttributesCount: z.number().int().nonnegative(),
  })
  .strict();

/** 本地版本化快照，显式保留 Resource/Scope；并非 OTLP JSON 线格式。 */
export const telemetrySpanSnapshotSchema = z
  .object({
    version: z.literal(1),
    context: contextSchema,
    parentContext: contextSchema.nullable(),
    name: z.string(),
    kind: kindSchema,
    status: statusSchema,
    startTime: telemetryTimeSchema,
    endTime: telemetryTimeSchema.nullable(),
    duration: telemetryTimeSchema,
    resource: resourceSchema,
    scope: scopeSchema,
    attributes: traceAttributesSchema,
    events: z.array(eventSchema),
    links: z.array(linkSchema),
    dropped: droppedSchema,
    localDropped: droppedSchema,
  })
  .strict();
export type TelemetrySpanSnapshot = z.infer<typeof telemetrySpanSnapshotSchema>;

/** 展示 DTO 使用 ISO 时间与毫秒耗时，持久化快照保留原始精度。 */
export const traceSpanEventSchema = z
  .object({
    name: z.string(),
    timestamp: z.iso.datetime(),
    attributes: traceAttributesSchema,
    droppedAttributesCount: z.number().int().nonnegative(),
  })
  .strict();
export type TraceSpanEvent = z.infer<typeof traceSpanEventSchema>;
export const traceSpanSchema = z
  .object({
    traceId: traceIdSchema,
    spanId: spanIdSchema,
    parentSpanId: spanIdSchema.nullable(),
    traceFlags: z.number().int().min(0).max(255),
    traceState: z.string().optional(),
    name: z.string(),
    kind: kindSchema,
    status: statusSchema,
    startTime: z.iso.datetime(),
    endTime: z.iso.datetime().nullable(),
    durationMs: z.number().nonnegative(),
    resource: resourceSchema,
    scope: scopeSchema,
    attributes: traceAttributesSchema,
    events: z.array(traceSpanEventSchema),
    links: z.array(linkSchema),
    dropped: droppedSchema,
    localDropped: droppedSchema,
  })
  .strict();
export type TraceSpan = z.infer<typeof traceSpanSchema>;

/** 摘要仅描述已观察范围；缺少根 Span 不代表链路仍在执行或已经成功。 */
export const sessionTraceSchema = z
  .object({
    traceId: traceIdSchema,
    sessionId: z.string().min(1),
    rootSpanId: spanIdSchema.nullable(),
    operation: z.string(),
    userInputPreview: z.string().optional(),
    startTime: z.iso.datetime(),
    endTime: z.iso.datetime().nullable(),
    active: z.boolean(),
    spanCount: z.number().int().nonnegative(),
    errorCount: z.number().int().nonnegative(),
    modelCount: z.number().int().nonnegative(),
    toolCount: z.number().int().nonnegative(),
    integrity: z.literal("unknown"),
    spans: z.array(traceSpanSchema),
    nextSpanCursor: z.string().nullable(),
  })
  .strict();
export type SessionTrace = z.infer<typeof sessionTraceSchema>;

/** 观测降级与缓冲状态；不暴露数据库路径、凭据或原始异常。 */
export const telemetryStatusSchema = z
  .object({
    enabled: z.boolean(),
    storage: z.enum(["starting", "available", "absent", "unavailable", "closed"]),
    queueSpans: z.number().int().nonnegative(),
    queueBytes: z.number().int().nonnegative(),
    droppedSpans: z.number().int().nonnegative(),
    droppedActiveSpans: z.number().int().nonnegative(),
    reasonCode: z.string().nullable(),
  })
  .strict();
export type TelemetryStatus = z.infer<typeof telemetryStatusSchema>;

/** 会话列表为有界游标页，Span 详情另按 nextSpanCursor 继续读取。 */
export const listSessionTracesResponseSchema = z
  .object({
    traces: z.array(sessionTraceSchema),
    nextCursor: z.string().nullable(),
    telemetry: telemetryStatusSchema,
  })
  .strict();
export type ListSessionTracesResponse = z.infer<typeof listSessionTracesResponseSchema>;
export const sessionTraceResponseSchema = z.object({ trace: sessionTraceSchema }).strict();

/** 按需从 Pi 读取的内容投影，不进入任何观测表或导出管线。 */
export const traceContentSchema = z
  .object({
    input: piJsonValueSchema.optional(),
    output: piJsonValueSchema.optional(),
  })
  .strict();
export type TraceContent = z.infer<typeof traceContentSchema>;
