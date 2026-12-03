import type { z } from "zod";
import {
  ATTACHMENT_ENTRY_TYPE,
  CONTINUATION_ENTRY_TYPE,
  IMAGE_REQUEST_ABANDONED,
  IMAGE_REQUEST_END,
  IMAGE_REQUEST_INTENT,
  IMAGE_REQUEST_RECEPTION,
  PLAN_DOCUMENT_ENTRY_TYPE,
  PLAN_EXECUTION_ENTRY_TYPE,
  PLAN_MODE_ENTRY_TYPE,
  PLAN_SELECTION_ENTRY_TYPE,
  QUOTED_USER_ENTRY_TYPE,
  RESPONSE_FILE_OPERATIONS_ENTRY_TYPE,
  RESPONSE_STOP_ENTRY_TYPE,
  TOOL_INPUT_ENTRY_TYPE,
  TOOL_RESULT_ENTRY_TYPE,
  TASK_GROUP_STATE_ENTRY_TYPE,
  taskGroupStateEntrySchema,
  attachmentManifestSchema,
  continuationDetailsSchema,
  imageAbandonedSchema,
  imageEndSchema,
  imageIntentSchema,
  imageReceptionSchema,
  piSessionEntrySchema,
  planDocumentEntrySchema,
  planExecutionDetailsSchema,
  planModeEntryDataSchema,
  planSelectionEntrySchema,
  quotedUserEntryDataSchema,
  responseFileOperationsDataSchema,
  responseStopDataSchema,
  toolInputEntryDataSchema,
  toolResultEntryDataSchema,
  type PiSessionEntry,
} from "@meerkat/protocol";
import { ApiServiceError } from "../server/errors.js";

type StandardEntryType = Exclude<PiSessionEntry["type"], "custom" | "custom_message">;
type CustomEntryType = "custom" | "custom_message";

interface CustomRecordDefinition {
  readonly kind: CustomEntryType;
  readonly dataId: (payload: unknown) => string | null;
}

/** 正文校验和业务身份提取共用同一契约；没有单一业务对象的记录不投影 data_id。 */
function customRecord<S extends z.ZodType>(
  kind: CustomEntryType,
  schema: S,
  dataId: (payload: z.output<S>) => string | null = () => null,
): CustomRecordDefinition {
  return { kind, dataId: (payload) => dataId(schema.parse(payload)) };
}

// 内置 customType 与存储 type 使用同一名称；所有新增内置类型都必须在此登记。
const customRecords = {
  [PLAN_DOCUMENT_ENTRY_TYPE]: customRecord(
    "custom",
    planDocumentEntrySchema,
    (data) => data.plan.id,
  ),
  [PLAN_SELECTION_ENTRY_TYPE]: customRecord(
    "custom",
    planSelectionEntrySchema,
    (data) => data.planId,
  ),
  [PLAN_MODE_ENTRY_TYPE]: customRecord("custom", planModeEntryDataSchema),
  [TASK_GROUP_STATE_ENTRY_TYPE]: customRecord(
    "custom",
    taskGroupStateEntrySchema,
    (data) => data.group.groupId,
  ),
  [PLAN_EXECUTION_ENTRY_TYPE]: customRecord(
    "custom_message",
    planExecutionDetailsSchema,
    (data) => data.planId,
  ),
  [CONTINUATION_ENTRY_TYPE]: customRecord("custom_message", continuationDetailsSchema),
  [IMAGE_REQUEST_INTENT]: customRecord(
    "custom",
    imageIntentSchema,
    (data) => data.request.requestId,
  ),
  [IMAGE_REQUEST_RECEPTION]: customRecord("custom", imageReceptionSchema, (data) => data.requestId),
  [IMAGE_REQUEST_END]: customRecord("custom", imageEndSchema, (data) => data.requestId),
  [IMAGE_REQUEST_ABANDONED]: customRecord("custom", imageAbandonedSchema, (data) => data.requestId),
  [ATTACHMENT_ENTRY_TYPE]: customRecord("custom", attachmentManifestSchema),
  [TOOL_INPUT_ENTRY_TYPE]: customRecord("custom", toolInputEntryDataSchema),
  [TOOL_RESULT_ENTRY_TYPE]: customRecord("custom", toolResultEntryDataSchema),
  [QUOTED_USER_ENTRY_TYPE]: customRecord("custom", quotedUserEntryDataSchema),
  [RESPONSE_STOP_ENTRY_TYPE]: customRecord("custom", responseStopDataSchema),
  [RESPONSE_FILE_OPERATIONS_ENTRY_TYPE]: customRecord("custom", responseFileOperationsDataSchema),
} as const;

type BuiltinCustomRecordType = keyof typeof customRecords;
const definitions = new Map<string, CustomRecordDefinition>(Object.entries(customRecords));

/** 内置类型采用封闭清单；外部 Custom 使用固定 Pi 类别，原始名称只保存在正文中。 */
export type PiEntryRecordType =
  `pi.${StandardEntryType}` | "pi.custom" | "pi.custom_message" | BuiltinCustomRecordType;

/** 原生正文的完整固定清单；分页和水位逐类定位，跳过模型增量。 */
export const PI_ENTRY_RECORD_TYPES: readonly PiEntryRecordType[] = [
  ...piSessionEntrySchema.options
    .map((schema) => schema.shape.type.value)
    .filter((type): type is StandardEntryType => type !== "custom" && type !== "custom_message")
    .map((type) => `pi.${type}` as const),
  "pi.custom",
  "pi.custom_message",
  ...(Object.keys(customRecords) as BuiltinCustomRecordType[]),
];
const entryRecordTypes: ReadonlySet<string> = new Set(PI_ENTRY_RECORD_TYPES);

/** 识别可写入的原生 Entry 分类；应用事件不属于 Entry。 */
export function isPiEntryRecordType(type: string): type is PiEntryRecordType {
  return entryRecordTypes.has(type);
}

/** 选择已登记的内置类型或固定外部类别；内置名称拼错、原生类别不符时拒绝写入。 */
export function piCustomRecordType(kind: CustomEntryType, customType: string): PiEntryRecordType {
  const definition = definitions.get(customType);
  if (definition) {
    if (definition.kind !== kind)
      throw new ApiServiceError("STORAGE_CONSISTENCY_ERROR", "内置 Custom 的 Pi 类别不匹配。");
    return customType as BuiltinCustomRecordType;
  }
  if (customType.startsWith("custom."))
    throw new ApiServiceError("STORAGE_CONSISTENCY_ERROR", "未登记的内置 Custom 类型。");
  return `pi.${kind}`;
}

/** 从已校验的同一 Entry 快照生成分类及业务对象身份；原生 JSON 保持完整。 */
export function piEntryRecordMetadata(entry: PiSessionEntry): {
  type: PiEntryRecordType;
  dataId: string | null;
} {
  if (entry.type !== "custom" && entry.type !== "custom_message")
    return { type: `pi.${entry.type}`, dataId: null };
  const type = piCustomRecordType(entry.type, entry.customType);
  const payload = entry.type === "custom" ? entry.data : entry.details;
  return { type, dataId: definitions.get(entry.customType)?.dataId(payload) ?? null };
}

/**
 * 从存储分类还原 Pi 类别，结构读取无需解析完整正文。
 * @param alias 内部固定 SQL 别名，不得传入用户输入。
 * @returns 原生 Entry 类别的 SQL 表达式。
 */
export function piEntryTypeSql(alias: "" | "body" | "run_event" = ""): string {
  const column = alias ? `${alias}.type` : "type";
  const messageTypes = Object.entries(customRecords)
    .filter(([, definition]) => definition.kind === "custom_message")
    .map(([type]) => `'${type}'`)
    .join(", ");
  return `CASE WHEN ${column} IN (${messageTypes}) THEN 'custom_message'
    WHEN ${column} GLOB 'custom.*' THEN 'custom' ELSE substr(${column}, 4) END`;
}

/** 图片历史窗口识别的请求记录类型；均有非空 data_id。 */
export const IMAGE_REQUEST_RECORD_TYPES_SQL = [
  IMAGE_REQUEST_INTENT,
  IMAGE_REQUEST_RECEPTION,
  IMAGE_REQUEST_END,
]
  .map((type) => `'${type}'`)
  .join(", ");
