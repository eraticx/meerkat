import { piCustomRecordType } from "../storage/run-event-type.js";
import {
  imageResultReferenceSchema,
  imageRequestSummarySchema,
  imageBatchResultSchema,
  RUNTIME_PAGE_BYTE_LIMIT,
  SESSION_ENTRY_INLINE_BYTE_LIMIT,
  TOOL_RESULT_ENTRY_TYPE,
  type ImageResultReference,
  type ImageRequestState,
  type SessionEntryReference,
} from "@meerkat/protocol";
import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";
import {
  inconsistent,
  rowInteger,
  rowText,
  type RuntimeRow,
} from "../session/runtime/runtime-sql.js";
import type { ImageResultRecord } from "./result-record.js";

interface DeferredImageResult {
  reference: ImageResultReference;
  phase: NonNullable<ImageRequestState["result"]>["outcome"];
  summary: ImageRequestState["summary"];
}

/** Admits small selected result bodies under one image window's cumulative raw-JSON budget. */
export class ImageResultViewBudget {
  private bytes = 0;
  private readonly admitted = new Set<string>();
  private readonly deferred = new Map<string, DeferredImageResult>();

  public constructor(
    private readonly storage: SessionRuntimeStorage,
    private readonly sessionId: string,
  ) {}

  /** Reserves all unique bodies before any is loaded; a large input/child result makes the whole selection deferred. */
  public admit(entries: readonly SessionEntryReference[]): boolean {
    const unique = new Map(entries.map((entry) => [entry.id, entry]));
    let added = 0;
    for (const entry of unique.values()) {
      if (entry.sessionId !== this.sessionId) throw inconsistent("图片正文准入跨会话。");
      if (this.admitted.has(entry.id)) continue;
      if (entry.byteLength > SESSION_ENTRY_INLINE_BYTE_LIMIT) return false;
      added += entry.byteLength;
    }
    if (this.bytes + added > RUNTIME_PAGE_BYTE_LIMIT) return false;
    this.bytes += added;
    for (const id of unique.keys()) this.admitted.add(id);
    return true;
  }

  /** Returns an exact reference and committed summary before a large body is loaded or decoded in JavaScript. */
  public reference(result: ImageResultRecord): DeferredImageResult | null {
    const known = this.deferred.get(result.id);
    if (known) return known;
    if (this.admitted.has(result.id)) return null;
    const entry = this.storage.inspection.entryReference(this.sessionId, result.id);
    if (this.admit([entry])) return null;
    const identity = result.customIdentity;
    const details = identity ? "$.data.result.details" : "$.message.details";
    const scope = identity
      ? `AND body.type = ?
         AND json_extract(body.data_json, '$.data.version') = 1
         AND json_extract(body.data_json, '$.data.sessionId') = ?
         AND json_extract(body.data_json, '$.data.runId') = ?
         AND json_extract(body.data_json, '$.data.invocationId') = ?
         AND json_extract(body.data_json, '$.data.messageId') = ?
         AND json_extract(body.data_json, '$.data.toolCallId') = ?`
      : `AND json_extract(body.data_json, '$.message.role') = 'toolResult'
         AND json_extract(body.data_json, '$.message.toolCallId') = ?
         AND json_extract(body.data_json, '$.message.toolName') = ?`;
    const parameters = identity
      ? [
          piCustomRecordType("custom", TOOL_RESULT_ENTRY_TYPE),
          identity.sessionId,
          identity.runId,
          identity.invocationId,
          identity.messageId,
          identity.toolCallId,
        ]
      : [result.toolCallId, result.toolName];
    const row = this.storage.sql.get(
      `SELECT body.id AS record_id,
        CASE WHEN json_extract(body.data_json, '${details}.type') = 'meerkat.image-result.v1'
            AND json_extract(body.data_json, '${details}.kind') = 'batch'
          THEN '${identity ? "image-custom-batch-v1" : "image-batch-v1"}' END AS format,
        CASE WHEN json_extract(body.data_json, '${details}.outcome') IN
          ('succeeded', 'partial', 'failed', 'unknown', 'not_started', 'stopped')
          THEN json_extract(body.data_json, '${details}.outcome') END AS outcome,
        CASE WHEN json_type(body.data_json, '${details}.input.count') IN ('integer', 'real')
          THEN json_extract(body.data_json, '${details}.input.count') END AS planned,
        coalesce(sum(json_array_length(item.value, '$.images')), 0) AS actual,
        coalesce(sum(json_extract(item.value, '$.state') = 'pending'), 0) AS pending,
        coalesce(sum(json_extract(item.value, '$.state') = 'started'), 0) AS started,
        coalesce(sum(json_extract(item.value, '$.state') = 'succeeded'), 0) AS succeeded,
        coalesce(sum(json_extract(item.value, '$.state') = 'failed'), 0) AS failed,
        coalesce(sum(json_extract(item.value, '$.state') = 'unknown'), 0) AS unknown,
        coalesce(sum(json_extract(item.value, '$.state') = 'not_started'), 0) AS not_started
       FROM run_event body LEFT JOIN json_each(body.data_json, '${details}.items') item
       WHERE body.id = ? AND body.session_id = ? AND body.entry_id IS NOT NULL
         ${scope}
         AND json_extract(body.data_json, '${details}.originSessionId') = ?`,
      BigInt(entry.recordId),
      this.sessionId,
      ...parameters,
      result.originSessionId,
    );
    if (!row || row["record_id"] === null) throw inconsistent("图片结果引用的身份不一致。");
    const view: DeferredImageResult = {
      reference: imageResultReferenceSchema.parse({
        entry,
        format: row["format"],
        toolName: result.toolName,
        ...(identity ? { identity } : {}),
      }),
      phase: imageBatchResultSchema.shape.outcome.parse(rowText(row, "outcome")),
      summary: imageRequestSummarySchema.parse({
        plannedItemCount: count(row, "planned"),
        actualImageCount: count(row, "actual"),
        itemCounts: {
          pending: count(row, "pending"),
          started: count(row, "started"),
          succeeded: count(row, "succeeded"),
          failed: count(row, "failed"),
          unknown: count(row, "unknown"),
          not_started: count(row, "not_started"),
        },
      }),
    };
    this.deferred.set(result.id, view);
    return view;
  }
}

function count(row: RuntimeRow, field: string): number {
  const value = rowInteger(row, field);
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw inconsistent("图片结果计数超出范围。");
  return Number(value);
}
