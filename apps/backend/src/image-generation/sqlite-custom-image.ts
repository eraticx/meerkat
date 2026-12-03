import { piCustomRecordType } from "../storage/run-event-type.js";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  TOOL_INPUT_ENTRY_TYPE,
  TOOL_RESULT_ENTRY_TYPE,
  imageBatchInputSchema,
  imageCustomToolBody,
  imageCustomResultDetails,
  type ToolEntryIdentity,
} from "@meerkat/protocol";
import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";
import { inconsistent, rowText, type RuntimeRow } from "../session/runtime/runtime-sql.js";
import type { ImageResultRecord } from "./result-record.js";

const namespace = `AND json_extract(body.data_json, '$.data.version') = 1
  AND json_extract(body.data_json, '$.data.sessionId') = ?
  AND json_extract(body.data_json, '$.data.runId') = ?
  AND json_extract(body.data_json, '$.data.invocationId') = ?
  AND json_extract(body.data_json, '$.data.messageId') = ?
  AND json_extract(body.data_json, '$.data.toolCallId') = ?`;
const custom = `body.entry_id IS NOT NULL AND body.type = ?`;

/** Scoped native Custom lookups support nested batches without inventing Assistant tool declarations or copying Run controls. */
export class SqliteCustomImageQueries {
  public constructor(
    private readonly storage: SessionRuntimeStorage,
    private readonly sessionId: string,
    private readonly readEntry: (id: string) => SessionEntry | null,
  ) {}

  /** Reads one already located fixed input through the caller's shared body budget. */
  public input(entryId: string, identity: ToolEntryIdentity) {
    const entry = this.readEntry(entryId);
    if (!entry || entry.id !== entryId) throw inconsistent("嵌套图片固定输入缺失。");
    return imageBatchInputSchema.parse(imageCustomToolBody(entry, identity, "input"));
  }

  /** Verifies only scalar result identity before returning a lazy canonical image result. Generic failures remain non-image results. */
  public result(entryId: string, identity: ToolEntryIdentity): ImageResultRecord | null {
    const row = this.storage.sql.get(
      `SELECT CASE WHEN json_extract(body.data_json, '$.data.result.details.type') = 'meerkat.image-result.v1'
        AND json_extract(body.data_json, '$.data.result.details.kind') = 'batch' THEN 1 ELSE 0 END AS is_image,
        json_extract(body.data_json, '$.data.result.details.originSessionId') = ? AS origin_valid
       FROM run_event body WHERE body.session_id = ? AND body.entry_id = ?
         AND ${custom} ${namespace}`,
      identity.sessionId,
      this.sessionId,
      entryId,
      piCustomRecordType("custom", TOOL_RESULT_ENTRY_TYPE),
      ...parameters(identity),
    );
    if (!row) throw inconsistent("嵌套图片结果的 Custom 身份不一致。");
    if (row["is_image"] !== 1n) return null;
    if (row["origin_valid"] !== 1n) throw inconsistent("嵌套图片结果来源不一致。");
    return {
      id: entryId,
      toolCallId: identity.toolCallId,
      toolName: "generate_images",
      originSessionId: identity.sessionId,
      customIdentity: identity,
      readDetails: () => {
        const entry = this.readEntry(entryId);
        if (!entry || entry.id !== entryId) throw inconsistent("嵌套图片结果正文缺失。");
        return imageCustomResultDetails(entry, identity);
      },
    };
  }

  /** Finds the latest fixed input on the consumption's own ancestor prefix, stopping at its exact declaring Assistant. */
  public inputBefore(receiptEntryId: string, identity: ToolEntryIdentity): string | null {
    const row = this.storage.sql.get(
      `WITH RECURSIVE path(record_id, entry_id, parent_id) AS (
        SELECT id, run_event.entry_id, run_event.parent_entry_id FROM run_event
        WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?
        UNION ALL
        SELECT body.id, body.entry_id, body.parent_entry_id
        FROM path JOIN run_event body ON body.session_id = ? AND body.entry_id IS NOT NULL
          AND body.entry_id = path.parent_id AND body.id < path.record_id
        WHERE path.entry_id <> ?
      ) SELECT path.entry_id FROM path JOIN run_event body ON body.id = path.record_id
        WHERE body.session_id = ? AND ${custom} ${namespace}
        ORDER BY path.record_id DESC LIMIT 1`,
      this.sessionId,
      receiptEntryId,
      this.sessionId,
      identity.messageId,
      this.sessionId,
      piCustomRecordType("custom", TOOL_INPUT_ENTRY_TYPE),
      ...parameters(identity),
    );
    return row ? rowText(row, "entry_id") : null;
  }

  /** Resolves inherited results within one Assistant tail; multiple branches require one proven current-branch candidate. */
  public inheritedResult(
    identity: ToolEntryIdentity,
    branch: ReadonlySet<string>,
  ): ImageResultRecord | null {
    const rows = this.storage.sql
      .statement(
        `WITH RECURSIVE tail(record_id, entry_id, role) AS (
        SELECT id, run_event.entry_id, json_extract(data_json, '$.message.role') FROM run_event
        WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?
        UNION ALL
        SELECT body.id, body.entry_id, json_extract(body.data_json, '$.message.role')
        FROM tail JOIN run_event body ON body.session_id = ? AND body.entry_id IS NOT NULL
          AND body.parent_entry_id = tail.entry_id AND body.id > tail.record_id
        WHERE tail.entry_id = ? OR tail.role IS NULL OR tail.role NOT IN ('assistant', 'user')
      ) SELECT tail.entry_id FROM tail JOIN run_event body ON body.id = tail.record_id
        WHERE body.session_id = ? AND ${custom} ${namespace} ORDER BY body.id`,
      )
      .iterate(
        this.sessionId,
        identity.messageId,
        this.sessionId,
        identity.messageId,
        this.sessionId,
        piCustomRecordType("custom", TOOL_RESULT_ENTRY_TYPE),
        ...parameters(identity),
      );
    let first: string | null = null;
    let current: string | null = null;
    let count = 0;
    let currentCount = 0;
    for (const value of rows) {
      const id = rowText(value as RuntimeRow, "entry_id");
      first ??= id;
      count += 1;
      if (branch.has(id)) {
        current = id;
        currentCount += 1;
      }
    }
    if (count > 1 && currentCount !== 1) throw inconsistent("嵌套图片继承结果存在分支歧义。");
    const entryId = count === 1 ? first : current;
    return entryId ? this.result(entryId, identity) : null;
  }
}

function parameters(identity: ToolEntryIdentity): string[] {
  return [
    identity.sessionId,
    identity.runId,
    identity.invocationId,
    identity.messageId,
    identity.toolCallId,
  ];
}
