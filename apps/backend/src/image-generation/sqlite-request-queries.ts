import { IMAGE_REQUEST_RECORD_TYPES_SQL, piCustomRecordType } from "../storage/run-event-type.js";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  IMAGE_REQUEST_INTENT,
  IMAGE_REQUEST_RECEPTION,
  IMAGE_REQUEST_END,
  IMAGE_GENERATION_TOOL,
  piToolCallContentSchema,
} from "@meerkat/protocol";
import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";
import { NativeSessionQueries } from "../session/history/native-queries.js";
import {
  nativeBodyMetadataColumns,
  readBoundedNativeBodies,
  NativeBodyReadBudget,
} from "../session/history/native-body-reader.js";
import {
  inconsistent,
  rowInteger,
  rowText,
  type RuntimeRow,
} from "../session/runtime/runtime-sql.js";
import type { ImageResultRecord } from "./result-record.js";

const customRequestWhere = `session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.type = ? AND data_id = ?`;
// Only bounded identity strings cross into JavaScript; malformed metadata cannot bypass body admission.
const resultIdentityColumns = [
  ["$.id", "entry_id"],
  ["$.message.role", "role"],
  ["$.message.toolCallId", "tool_call_id"],
  ["$.message.toolName", "tool_name"],
  ["$.message.details.type", "result_type"],
  ["$.message.details.kind", "result_kind"],
  ["$.message.details.originSessionId", "origin_session_id"],
]
  .map(
    ([path, alias]) => `CASE WHEN json_type(data_json, '${path}') = 'text'
  AND length(CAST(json_extract(data_json, '${path}') AS BLOB)) BETWEEN 1 AND 256
  THEN json_extract(data_json, '${path}') END AS ${alias}`,
  )
  .join(", ");
export type NativeCustomEntry = Extract<SessionEntry, { type: "custom" }>;
type ImageCall = Pick<
  ReturnType<typeof piToolCallContentSchema.parse>,
  "type" | "id" | "name" | "arguments"
>;
/** Minimal User identity for projection; cold reads do not select the input's text or images. */
export type ImageRequestUser = { id: string; type: "message"; message: { role: "user" } };

/** Indexed, request-scoped native reads. Fork history resolves saved bodies in the destination Session. */
export class SqliteImageRequestQueries {
  public readonly native: NativeSessionQueries;
  private readonly budget = new NativeBodyReadBudget();
  private readonly entries = new Map<string, SessionEntry>();
  private readonly resultRecords = new Map<string, ImageResultRecord>();
  private readonly assistants = new Map<string, string | null>();
  private readonly calls = new Map<string, ImageCall>();
  private readonly usersByIntent = new Map<string, ImageRequestUser[]>();
  public constructor(
    public readonly storage: SessionRuntimeStorage,
    public readonly sessionId: string,
  ) {
    this.native = new NativeSessionQueries(storage);
  }

  /** Reuses a body only within this read operation; misses share the complete image window's admission budget. */
  public entry(entryId: string): SessionEntry | null {
    const known = this.entries.get(entryId);
    if (known) return known;
    const entry = this.storage.entriesById(this.sessionId, [entryId], this.budget).get(entryId);
    if (entry) this.entries.set(entry.id, entry);
    return entry ?? null;
  }

  /**
   * Reads only one actual ToolCall block from its exact Assistant, never the surrounding text or unrelated calls.
   * The selected block shares the window's raw-JSON budget; ambiguous declarations fail before body allocation.
   */
  public imageCall(messageId: string, toolCallId: string) {
    const key = JSON.stringify([messageId, toolCallId]);
    const known = this.calls.get(key);
    if (known) return known;
    const rows = this.storage.sql
      .statement(
        `SELECT body.id AS record_id, block.key AS content_index,
        json_extract(block.value, '$.name') = ? AS name_matches,
        length(CAST(block.value AS BLOB)) AS byte_length
       FROM run_event body JOIN json_each(body.data_json, '$.message.content') block
       WHERE body.session_id = ? AND body.entry_id IS NOT NULL AND body.entry_id = ?
         AND body.type = 'pi.message'
         AND json_extract(body.data_json, '$.message.role') = 'assistant'
         AND json_type(body.data_json, '$.message.content') = 'array'
         AND block.type = 'object' AND json_extract(block.value, '$.type') = 'toolCall'
         AND json_extract(block.value, '$.id') = ? LIMIT 2`,
      )
      .all(IMAGE_GENERATION_TOOL, this.sessionId, messageId, toolCallId) as RuntimeRow[];
    const row = rows[0];
    if (!row) return undefined;
    if (rows.length !== 1 || !row || row["name_matches"] !== 1n)
      throw inconsistent("图片调用声明缺失或同一 Assistant 中调用 ID 重复。");
    const length = rowInteger(row, "byte_length");
    const index = rowInteger(row, "content_index");
    if (index < 0n) throw inconsistent("图片调用内容块位置无效。");
    this.budget.admit(length);
    const path = `$.message.content[${index}]`;
    const body = this.storage.sql.get(
      `SELECT CASE WHEN length(CAST(json_extract(data_json, ?) AS BLOB)) = ?
         THEN json_extract(data_json, ?) END AS call_json
       FROM run_event WHERE id = ? AND session_id = ? AND run_event.entry_id IS NOT NULL`,
      path,
      length,
      path,
      rowInteger(row, "record_id"),
      this.sessionId,
    );
    if (!body || typeof body["call_json"] !== "string")
      throw inconsistent("已准入的图片调用内容块缺失或长度变化。");
    const parsed = piToolCallContentSchema.parse(JSON.parse(body["call_json"]) as unknown);
    if (parsed.id !== toolCallId || parsed.name !== IMAGE_GENERATION_TOOL)
      throw inconsistent("图片消费的工具调用身份不一致。");
    const call: ImageCall = {
      type: parsed.type,
      id: parsed.id,
      name: parsed.name,
      arguments: parsed.arguments,
    };
    this.calls.set(key, call);
    return call;
  }

  /** Selects page request identities without reading message text, including Users whose intent is outside the page. */
  public windowRequestIds(entryIds: readonly string[]): Set<string> {
    if (entryIds.length > 256) throw inconsistent("图片历史身份窗口超出范围。");
    const rows = this.storage.sql
      .statement(
        `SELECT CASE
        WHEN body.type IN (${IMAGE_REQUEST_RECORD_TYPES_SQL})
        THEN body.data_id
        ELSE intent.data_id END AS request_id
      FROM run_event body LEFT JOIN run_event intent
        ON intent.session_id = body.session_id AND intent.entry_id IS NOT NULL
        AND json_extract(body.data_json, '$.message.role') = 'user'
        AND intent.entry_id = body.parent_entry_id
        AND intent.type = 'custom.image.request.intent'
      WHERE body.session_id = ? AND body.entry_id IS NOT NULL
        AND body.entry_id IN (SELECT value FROM json_each(?))`,
      )
      .iterate(this.sessionId, JSON.stringify(entryIds));
    const ids = new Set<string>();
    for (const value of rows) {
      const id = (value as RuntimeRow)["request_id"];
      if (typeof id === "string" && id) ids.add(id);
      else if (id !== null) throw inconsistent("图片历史请求身份无效。");
    }
    return ids;
  }

  /** Looks up only an already identified intent's page identity, not its potentially large description. */
  public intentRequestId(entryId: string): string | null {
    const row = this.storage.sql.get(
      `SELECT data_id AS request_id FROM run_event
      WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?
        AND run_event.type = 'custom.image.request.intent'`,
      this.sessionId,
      entryId,
    );
    return row ? rowText(row, "request_id") : null;
  }

  /** Reads the exact local attempt plus inherited intents; superseded local attempts do not enter the body budget. */
  public intents(requestId: string, localIntentId: string | null): NativeCustomEntry[] {
    const rows = this.storage.sql
      .statement(
        `SELECT ${nativeBodyMetadataColumns()} FROM run_event
         WHERE ${customRequestWhere}
         AND (json_extract(data_json, '$.data.originSessionId') IS NOT ? OR run_event.entry_id = ?)
         ORDER BY id`,
      )
      .iterate(
        this.sessionId,
        piCustomRecordType("custom", IMAGE_REQUEST_INTENT),
        requestId,
        this.sessionId,
        localIntentId,
      );
    return this.readCustom(rows);
  }

  /** Selects the latest local control and first consumption per immutable identity before reading their bodies. */
  public receptions(requestId: string): NativeCustomEntry[] {
    const rows = this.storage.sql
      .statement(
        `WITH candidate AS MATERIALIZED (
           SELECT id, json_extract(data_json, '$.data.sessionId') AS origin_session_id,
             json_extract(data_json, '$.data.intentEntryId') AS intent_entry_id,
             json_extract(data_json, '$.data.userEntryId') AS user_entry_id,
             json_extract(data_json, '$.data.toolCallId') AS tool_call_id
           FROM run_event WHERE ${customRequestWhere}
         ), selected(id) AS (
           SELECT min(id) FROM candidate WHERE tool_call_id IS NOT NULL
           GROUP BY origin_session_id, intent_entry_id, user_entry_id
           UNION SELECT max(id) FROM candidate WHERE origin_session_id = ?
         ) SELECT ${nativeBodyMetadataColumns("body")} FROM selected JOIN run_event body ON body.id = selected.id
           WHERE body.session_id = ? AND body.entry_id IS NOT NULL ORDER BY body.id`,
      )
      .iterate(
        this.sessionId,
        piCustomRecordType("custom", IMAGE_REQUEST_RECEPTION),
        requestId,
        this.sessionId,
        this.sessionId,
      );
    return this.readCustom(rows);
  }

  /** Duplicate end facts retain the first result per User without materializing the later bodies. */
  public ends(requestId: string): NativeCustomEntry[] {
    const rows = this.storage.sql
      .statement(
        `WITH selected AS (
           SELECT min(id) AS id FROM run_event WHERE ${customRequestWhere}
           GROUP BY json_extract(data_json, '$.data.userEntryId')
         ) SELECT ${nativeBodyMetadataColumns("body")} FROM selected JOIN run_event body ON body.id = selected.id
           WHERE body.session_id = ? AND body.entry_id IS NOT NULL ORDER BY body.id`,
      )
      .iterate(
        this.sessionId,
        piCustomRecordType("custom", IMAGE_REQUEST_END),
        requestId,
        this.sessionId,
      );
    return this.readCustom(rows);
  }

  /** The native parent index selects only the intent's direct User, never an arbitrary later question. */
  public users(intentId: string): ImageRequestUser[] {
    const known = this.usersByIntent.get(intentId);
    if (known) return known;
    const rows = this.storage.sql
      .statement(
        `SELECT run_event.entry_id AS entry_id FROM run_event
      WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.parent_entry_id = ?
      AND json_extract(data_json, '$.message.role') = 'user' ORDER BY id`,
      )
      .iterate(this.sessionId, intentId);
    const users: ImageRequestUser[] = [];
    for (const value of rows) {
      users.push({
        id: rowText(value as RuntimeRow, "entry_id"),
        type: "message",
        message: { role: "user" },
      });
    }
    this.usersByIntent.set(intentId, users);
    return users;
  }

  /** Checks a committed root result's scalar identity without materializing its potentially large details. */
  public result(
    entryId: string,
    expected?: { toolCallId: string; toolName: string },
  ): ImageResultRecord | null {
    const row = this.storage.sql.get(
      `SELECT ${resultIdentityColumns} FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL
       AND run_event.entry_id = ?`,
      this.sessionId,
      entryId,
    );
    if (!row) throw inconsistent("图片结果正文缺失。");
    if (
      expected &&
      (row["role"] !== "toolResult" ||
        row["tool_call_id"] !== expected.toolCallId ||
        row["tool_name"] !== expected.toolName)
    )
      throw inconsistent("图片根调用结果身份不一致。");
    return this.readResultIdentity(row);
  }

  private readResultIdentity(row: RuntimeRow): ImageResultRecord | null {
    if (
      row["role"] !== "toolResult" ||
      row["result_type"] !== "meerkat.image-result.v1" ||
      row["result_kind"] !== "batch"
    )
      return null;
    const id = rowText(row, "entry_id");
    let result = this.resultRecords.get(id);
    if (!result) {
      result = {
        id,
        toolCallId: rowText(row, "tool_call_id"),
        toolName: rowText(row, "tool_name"),
        originSessionId: rowText(row, "origin_session_id"),
        customIdentity: null,
        readDetails: () => {
          const entry = this.entry(id);
          if (entry?.type !== "message" || entry.message.role !== "toolResult")
            throw inconsistent("图片结果正文角色无效。");
          return entry.message.details;
        },
      };
      this.resultRecords.set(id, result);
    }
    return result;
  }

  /** Resolves only the nearest Assistant's identity, reusing structural prefixes without reading native bodies. */
  public assistantIdBefore(entryId: string): string | null {
    const path: string[] = [];
    let assistantId: string | null = null;
    for (const link of this.native.ancestors(this.sessionId, entryId)) {
      if (this.assistants.has(link.id)) {
        assistantId = this.assistants.get(link.id) ?? null;
        break;
      }
      path.push(link.id);
      if (link.type === "message" && link.role === "assistant") {
        assistantId = link.id;
        break;
      }
    }
    for (const id of path) this.assistants.set(id, assistantId);
    return assistantId;
  }

  /** Proves fork-result uniqueness from identities before reading one admitted body in this exact Assistant tail. */
  public inheritedResult(
    messageId: string,
    toolCallId: string,
    originSessionId: string,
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
      WHERE tail.role = 'toolResult' AND json_extract(body.data_json, '$.message.toolCallId') = ? ORDER BY body.id`,
      )
      .iterate(this.sessionId, messageId, this.sessionId, messageId, toolCallId);
    let first: string | null = null;
    let count = 0;
    let current: string | null = null;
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
    if (count === 0) return null;
    if (count > 1 && currentCount !== 1)
      throw inconsistent("图片继承结果存在多个无法唯一定位的分支。");
    const id = count === 1 ? first : current;
    const result = id ? this.result(id, { toolCallId, toolName: IMAGE_GENERATION_TOOL }) : null;
    if (result && result.originSessionId !== originSessionId)
      throw inconsistent("继承图片结果来源不一致。");
    return result;
  }

  private readCustom(rows: Iterable<unknown>): NativeCustomEntry[] {
    const entries: NativeCustomEntry[] = [];
    for (const entry of readBoundedNativeBodies(this.storage, this.sessionId, rows, this.budget)) {
      if (entry.type !== "custom") throw inconsistent("图片元数据不是原生 Custom Entry。");
      this.entries.set(entry.id, entry);
      entries.push(entry);
    }
    return entries;
  }
}
