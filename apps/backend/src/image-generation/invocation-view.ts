import { piCustomRecordType } from "../storage/run-event-type.js";
import {
  TOOL_INPUT_ENTRY_TYPE,
  TOOL_RESULT_ENTRY_TYPE,
  imageInvocationReferenceSchema,
  imageInvocationItem,
  imageItemsSummary,
  imageItemSchema,
  type ImageInvocationReference,
  type ImageInvocationChildReference,
  type ImageItem,
  type SessionRuntimeEvent,
} from "@meerkat/protocol";
import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";
import { inconsistent, rowInteger } from "../session/runtime/runtime-sql.js";
import { readImageInvocationCalls } from "./invocation-state.js";

type Binding = Extract<
  SessionRuntimeEvent,
  { type: "tool.created" | "tool.input_committed" | "tool.result_committed" }
>;

/** Reads indexed call facts and scalar previews only; running bodies are always loaded separately by immutable reference. */
export function readImageInvocationView(
  storage: SessionRuntimeStorage,
  sessionId: string,
  id: string,
) {
  const calls = readImageInvocationCalls(storage, sessionId, id);
  if (!calls) return null;
  const byId = new Map([calls.call, ...calls.children].map((call) => [call.id, call]));
  const links = new Map<string, Map<Binding["type"], Binding>>();
  for (const event of storage.invocationBindings(sessionId, [...byId.keys()])) {
    if (!(
      event.type === "tool.created" ||
      event.type === "tool.input_committed" ||
      event.type === "tool.result_committed"
    ))
      throw inconsistent("图片调用正文关联类型无效。");
    const call = event.toolInvocationId ? byId.get(event.toolInvocationId) : undefined;
    if (
      !call ||
      event.sessionId !== sessionId ||
      event.runId !== call.runId ||
      event.data.messageId !== call.messageId ||
      event.data.toolCallId !== call.toolCallId
    )
      throw inconsistent("图片调用正文关联超出当前消息范围。");
    const known = links.get(call.id) ?? new Map<Binding["type"], Binding>();
    if (known.has(event.type)) throw inconsistent("图片调用正文关联重复。");
    known.set(event.type, event);
    links.set(call.id, known);
  }
  for (const call of byId.values())
    if (!links.get(call.id)?.has("tool.created")) throw inconsistent("图片调用缺少声明关联。");
  const parent = calls.call;
  const effective = links.get(parent.id)?.get("tool.input_committed");
  if (parent.status === "pending" && parent.startedAt === null && !effective) return null;
  const input = effective ?? links.get(parent.id)?.get("tool.created");
  if (!input) throw inconsistent("图片父输入关联缺失。");
  const reference = imageInvocationReferenceSchema.parse({
    atRecordId: storage.latestRecordId(sessionId),
    parent,
    input: {
      kind:
        input.type === "tool.created" && parent.parentInvocationId === null
          ? "assistant"
          : "custom",
      entry: storage.inspection.entryReference(sessionId, input.data.entryId),
    },
    children: calls.children.map((call) => {
      const result = links.get(call.id)?.get("tool.result_committed");
      return {
        call,
        createdSeq: links.get(call.id)?.get("tool.created")?.seq,
        result: result ? storage.inspection.entryReference(sessionId, result.data.entryId) : null,
      };
    }),
  });
  const planned = plannedCount(storage, reference);
  if (planned === null) {
    if (parent.startedAt === null) return null;
    throw inconsistent("已分发图片调用缺少固定数量。");
  }
  if (reference.children.length > planned) throw inconsistent("图片子调用数量超出固定计划。");
  const previews = reference.children.map((child, index) =>
    childPreview(storage, reference, child, index),
  );
  const items: ImageItem[] = Array.from(
    { length: planned },
    (_, index) => previews[index]?.item ?? imageInvocationItem(index, null, null),
  );
  const summary = imageItemsSummary(
    planned,
    items,
    previews.reduce((count, preview) => count + preview.images, 0),
  );
  return { reference, items, summary };
}

function plannedCount(
  storage: SessionRuntimeStorage,
  reference: ImageInvocationReference,
): number | null {
  const parent = reference.parent;
  const entry = reference.input.entry;
  const row =
    reference.input.kind === "custom"
      ? storage.sql.get(
          `SELECT CASE WHEN json_type(data_json, '$.data.input.count') IN ('integer', 'real')
       THEN json_extract(data_json, '$.data.input.count') END AS planned
     FROM run_event WHERE id = ? AND session_id = ? AND run_event.entry_id IS NOT NULL
       AND run_event.type = ?
       AND json_extract(data_json, '$.data.version') = 1
       AND json_extract(data_json, '$.data.sessionId') = ? AND json_extract(data_json, '$.data.runId') = ?
       AND json_extract(data_json, '$.data.invocationId') = ? AND json_extract(data_json, '$.data.messageId') = ?
       AND json_extract(data_json, '$.data.toolCallId') = ?`,
          BigInt(entry.recordId),
          parent.sessionId,
          piCustomRecordType("custom", TOOL_INPUT_ENTRY_TYPE),
          parent.sessionId,
          parent.runId,
          parent.id,
          parent.messageId,
          parent.toolCallId,
        )
      : storage.sql.get(
          `SELECT sum(json_extract(block.value, '$.type') = 'toolCall'
       AND json_extract(block.value, '$.id') = ? AND json_extract(block.value, '$.name') = ?) AS matched,
       max(CASE WHEN json_extract(block.value, '$.type') = 'toolCall'
         AND json_extract(block.value, '$.id') = ? AND json_extract(block.value, '$.name') = ?
         AND json_type(block.value, '$.arguments.count') IN ('integer', 'real')
         THEN json_extract(block.value, '$.arguments.count') END) AS planned
     FROM run_event body JOIN json_each(body.data_json, '$.message.content') block
     WHERE body.id = ? AND body.session_id = ? AND body.entry_id IS NOT NULL
       AND body.type = 'pi.message'
       AND json_extract(body.data_json, '$.message.role') = 'assistant'`,
          parent.toolCallId,
          parent.toolName,
          parent.toolCallId,
          parent.toolName,
          BigInt(entry.recordId),
          parent.sessionId,
        );
  if (!row || (reference.input.kind === "assistant" && rowInteger(row, "matched") !== 1n))
    throw inconsistent("图片输入的声明或 Custom 身份不一致。");
  if (row["planned"] === null) return null;
  const value = row["planned"];
  return (typeof value === "bigint" && value >= 1n && value <= 4n) ||
    (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 4)
    ? Number(value)
    : null;
}

function childPreview(
  storage: SessionRuntimeStorage,
  reference: ImageInvocationReference,
  child: ImageInvocationChildReference,
  index: number,
) {
  const item = imageInvocationItem(index, child.call.status, null);
  if (!child.result) return { item, images: 0 };
  const row = storage.sql.get(
    `SELECT CASE WHEN json_extract(data_json, '$.data.result.details.type') = 'meerkat.image-result.v1'
        AND json_extract(data_json, '$.data.result.details.kind') = 'single' THEN 1 ELSE 0 END AS is_image,
       json_extract(data_json, '$.data.result.details.originSessionId') = ? AS origin_valid,
       json_extract(data_json, '$.data.result.details.item.itemIndex') = 0 AS index_valid,
       json_extract(data_json, '$.data.result.details.outcome') = json_extract(data_json, '$.data.result.details.item.state') AS outcome_valid,
       CASE WHEN json_extract(data_json, '$.data.result.details.item.state') IN ('succeeded', 'failed', 'unknown', 'not_started')
         THEN json_extract(data_json, '$.data.result.details.item.state') END AS state,
       CASE WHEN length(CAST(json_extract(data_json, '$.data.result.details.item.reasonCode') AS BLOB)) <= 64
         THEN json_extract(data_json, '$.data.result.details.item.reasonCode') END AS reason,
       CASE WHEN json_type(data_json, '$.data.result.details.item.images') = 'array'
         THEN json_array_length(data_json, '$.data.result.details.item.images') END AS images
     FROM run_event WHERE id = ? AND session_id = ? AND run_event.entry_id IS NOT NULL
       AND run_event.type = ?
       AND json_extract(data_json, '$.data.version') = 1
       AND json_extract(data_json, '$.data.sessionId') = ? AND json_extract(data_json, '$.data.runId') = ?
       AND json_extract(data_json, '$.data.invocationId') = ? AND json_extract(data_json, '$.data.messageId') = ?
       AND json_extract(data_json, '$.data.toolCallId') = ?`,
    reference.parent.sessionId,
    BigInt(child.result.recordId),
    reference.parent.sessionId,
    piCustomRecordType("custom", TOOL_RESULT_ENTRY_TYPE),
    child.call.sessionId,
    child.call.runId,
    child.call.id,
    child.call.messageId,
    child.call.toolCallId,
  );
  if (!row) throw inconsistent("图片子结果的 Custom 身份不一致。");
  if (rowInteger(row, "is_image") === 0n) return { item, images: 0 };
  if (row["origin_valid"] !== 1n || row["index_valid"] !== 1n || row["outcome_valid"] !== 1n)
    throw inconsistent("图片子结果的来源或状态无效。");
  const images = rowInteger(row, "images");
  if (images < 0n || images > BigInt(Number.MAX_SAFE_INTEGER))
    throw inconsistent("图片子结果数量超出范围。");
  return {
    item: imageItemSchema.parse({
      itemIndex: index,
      state: row["state"],
      reasonCode: row["reason"],
      images: [],
    }),
    images: Number(images),
  };
}
