import type { FileEntry, SessionEntry, SessionHeader } from "@earendil-works/pi-coding-agent";
import {
  PUBLIC_RUNTIME_EVENT_TYPES,
  RUNTIME_PAGE_BYTE_LIMIT,
  piSessionEntrySchema,
  runtimeCursorSchema,
  sessionRuntimeEventSchema,
  type RunSummary,
  type SessionRuntimeEvent,
  type ToolInvocationSummary,
} from "@meerkat/protocol";

import type { MeerkatDatabase } from "../../storage/database.js";
import { PI_ENTRY_RECORD_TYPES } from "../../storage/run-event-type.js";
import { ApiServiceError } from "../../server/errors.js";
import {
  RuntimeSql,
  inconsistent,
  invocationColumns,
  invocationFromRow,
  rowInteger,
  rowNullableText,
  rowText,
  rowTime,
  runFromRow,
  type RuntimeRow,
} from "./runtime-sql.js";
import { RuntimeTransaction } from "./runtime-transaction.js";
import { RuntimeApprovals } from "./runtime-approvals.js";
import { RuntimeQueries } from "./runtime-queries.js";
import { SqliteSessionHistory } from "../history/sqlite-history.js";
import { RunEventPublisher } from "../execution/run-event-publisher.js";
import { RuntimeInspection } from "./runtime-inspection.js";
import { NativeEntryPage, nativeEntryPageColumns } from "../history/native-entry-page.js";
import { SessionTaskGroups } from "../tasks/task-group-storage.js";
import {
  nativeBodyMetadataColumns,
  readBoundedNativeBodies,
  type NativeBodyReadBudget,
} from "../history/native-body-reader.js";

const publicTypes = PUBLIC_RUNTIME_EVENT_TYPES.map((type) => `'${type}'`).join(", ");
const changePublishers = new WeakMap<object, RunEventPublisher>();

// 固定原生分类与公开序号分别读取索引尾部，再取最大的记录水位。
const latestRunRecord = `SELECT max(record_id) AS id FROM (
  ${PI_ENTRY_RECORD_TYPES.map(
    (type) => `SELECT (
    SELECT id FROM run_event WHERE session_id = @sessionId AND run_id = @runId
      AND type = '${type}' ORDER BY id DESC LIMIT 1
  ) AS record_id`,
  ).join(" UNION ALL ")}
  UNION ALL SELECT (
    SELECT id FROM run_event WHERE session_id = @sessionId AND run_id = @runId
      AND seq IS NOT NULL ORDER BY seq DESC LIMIT 1
  ) AS record_id
)`;

export interface RuntimeScope {
  sessionId: string;
  runId: string | null;
  toolInvocationId: string | null;
}

/** Only returned after COMMIT; the Host may then publish these facts or act on the result. */
export interface RuntimeCommit<T> {
  value: T;
  events: readonly SessionRuntimeEvent[];
}

/** SQLite's authoritative Pi records and control facts; reads never instantiate an Agent. */
export class SessionRuntimeStorage {
  /** Shared across Host lifetimes; commit notifications are wakeups, SQLite remains the replay source. */
  public readonly changes: RunEventPublisher;
  public readonly sql: RuntimeSql;
  public readonly approvals: RuntimeApprovals;
  public readonly queries: RuntimeQueries;
  public readonly history: SqliteSessionHistory;
  public readonly inspection: RuntimeInspection;
  public readonly taskGroups: SessionTaskGroups;

  public constructor(database: MeerkatDatabase) {
    const changes = changePublishers.get(database.client) ?? new RunEventPublisher();
    changePublishers.set(database.client, changes);
    this.changes = changes;
    this.sql = new RuntimeSql(database);
    this.approvals = new RuntimeApprovals(this.sql);
    this.queries = new RuntimeQueries(this);
    this.history = new SqliteSessionHistory(this);
    this.inspection = new RuntimeInspection(this);
    this.taskGroups = new SessionTaskGroups(this.sql);
  }

  /**
   * Owns the outer write transaction and returns publishable events only after commit.
   * @throws On nested ownership, asynchronous work, consistency errors or failed commit.
   */
  public write<T>(action: (transaction: RuntimeTransaction) => T): RuntimeCommit<T> {
    const client = this.sql.database.client;
    if (client.inTransaction) throw inconsistent("会话写入必须由统一事务入口持有。");
    const commit = client
      .transaction(() => {
        const transaction = new RuntimeTransaction(this.sql);
        const value = action(transaction);
        if (value instanceof Promise) throw inconsistent("会话事务中不能等待异步操作。");
        transaction.validate();
        return { value, events: transaction.events };
      })
      .immediate();
    this.changes.publish(commit.events);
    return commit;
  }

  /** Reads state, native pages and watermarks synchronously from one SQLite view. */
  public readView<T>(read: () => T): T {
    return this.sql.database.client
      .transaction(() => {
        const value = read();
        if (value instanceof Promise) throw inconsistent("会话读视图中不能等待异步操作。");
        return value;
      })
      .deferred();
  }

  public getRun(sessionId: string, runId: string): RunSummary | null {
    const row = this.sql.get("SELECT * FROM run WHERE session_id = ? AND id = ?", sessionId, runId);
    return row ? runFromRow(row) : null;
  }

  public getActiveRun(sessionId: string): RunSummary | null {
    const row = this.sql.get(
      "SELECT * FROM run WHERE session_id = ? AND status IN ('pending', 'running', 'waiting_approval', 'waiting_input', 'cancelling')",
      sessionId,
    );
    return row ? runFromRow(row) : null;
  }

  /** 按 Session 和调用 ID 读取摘要，messageId 从关联事件还原；调用不存在时返回 null。 */
  public getInvocation(sessionId: string, invocationId: string): ToolInvocationSummary | null {
    const row = this.sql.get(
      `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND id = ?`,
      sessionId,
      invocationId,
    );
    return row ? invocationFromRow(row) : null;
  }

  /** Full canonical body for execution/recovery; public inspection uses references or the bounded batch reader. */
  public getEntry(sessionId: string, entryId: string): SessionEntry | null {
    const row = this.sql.get(
      "SELECT data_json FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?",
      sessionId,
      entryId,
    );
    return row ? parseEntry(rowText(row, "data_json")) : null;
  }

  /** Reads at most 100 identities; optional admission shares the 8 MiB budget across one operation's selections. */
  public entriesById(
    sessionId: string,
    entryIds: readonly string[],
    budget?: NativeBodyReadBudget,
  ): Map<string, SessionEntry> {
    const ids = [...new Set(entryIds)];
    if (ids.length > 100) throw inconsistent("正文批量读取超出数量上限。");
    return this.readView(() => {
      const entries = new Map<string, SessionEntry>();
      if (!ids.length) return entries;
      const rows = this.sql
        .statement(
          `SELECT ${nativeBodyMetadataColumns()} FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL
         AND run_event.entry_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
        )
        .iterate(sessionId, JSON.stringify(ids));
      for (const entry of readBoundedNativeBodies(this, sessionId, rows, budget))
        entries.set(entry.id, entry);
      return entries;
    });
  }

  /** Reads the immutable native header without loading any Entry bodies. */
  public header(sessionId: string): SessionHeader {
    const metadata = this.sql.get("SELECT metadata FROM session WHERE session_id = ?", sessionId);
    if (!metadata) throw inconsistent("会话缺少 Pi header。");
    const parsed: unknown = JSON.parse(rowText(metadata, "metadata"));
    if (!isHeader(parsed, sessionId)) throw inconsistent("会话 Pi header 无效。");
    return parsed;
  }

  /** Streams canonical bodies in append order; callers must not retain historical bodies in caches. */
  public *iterateEntries(sessionId: string): Generator<SessionEntry> {
    for (const value of this.sql
      .statement(
        "SELECT data_json FROM run_event WHERE session_id = ? AND entry_id IS NOT NULL ORDER BY id",
      )
      .iterate(sessionId))
      yield parseEntry(rowText(value as RuntimeRow, "data_json"));
  }

  /** Streams one canonical path in root-to-leaf order; SQLite owns sorting, not the JS heap. */
  public *iterateBranch(sessionId: string, leafId: string | null): Generator<SessionEntry> {
    if (leafId === null) return;
    const query = `WITH RECURSIVE path(id, parent_id) AS (
      SELECT id, parent_entry_id FROM run_event WHERE session_id = ? AND entry_id = ?
      UNION ALL SELECT body.id, body.parent_entry_id FROM path JOIN run_event body
        ON body.session_id = ? AND body.entry_id = path.parent_id AND body.id < path.id
    ) SELECT body.data_json FROM path JOIN run_event body ON body.id = path.id ORDER BY body.id`;
    for (const value of this.sql.statement(query).iterate(sessionId, leafId, sessionId))
      yield parseEntry(rowText(value as RuntimeRow, "data_json"));
  }

  /** Latest physical title, including explicit clears, without restoring a Pi manager. */
  public sessionName(sessionId: string): string | undefined {
    const row = this.sql.get(
      "SELECT data_json FROM run_event WHERE session_id = ? AND type = 'pi.session_info' ORDER BY id DESC LIMIT 1",
      sessionId,
    );
    const entry = row ? parseEntry(rowText(row, "data_json")) : null;
    return entry?.type === "session_info" ? entry.name?.trim() || undefined : undefined;
  }

  /** 从 Session metadata 读取原生 Header，再按追加顺序读取 Entry；公开事件不参与 Pi 恢复。 */
  public restore(sessionId: string): FileEntry[] {
    const records: FileEntry[] = [this.header(sessionId)];
    const nativeIds = new Set<string>();
    let cursor = 0n;
    const statement = this.sql.statement(
      "SELECT id, data_json FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND id > ? ORDER BY id LIMIT 256",
    );
    while (true) {
      const rows = statement.all(sessionId, cursor) as RuntimeRow[];
      for (const row of rows) {
        const entry = parseEntry(rowText(row, "data_json"));
        // A native parent must precede its child, including across branches and restore pages.
        if (nativeIds.has(entry.id) || (entry.parentId !== null && !nativeIds.has(entry.parentId)))
          throw inconsistent("会话原生父链缺失、逆序或存在循环。");
        nativeIds.add(entry.id);
        records.push(entry);
      }
      const last = rows.at(-1);
      if (!last || rows.length < 256) break;
      cursor = rowInteger(last, "id");
    }
    return records;
  }

  /** Physical append order remains independent from branch history and Run event sequences. */
  public entriesAfter(sessionId: string, since?: string, limit = 100) {
    const cursor = since ? this.entryRecordId(sessionId, since) : 0n;
    const rows = this.sql
      .statement(
        "SELECT id, data_json FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND id > ? ORDER BY id LIMIT ?",
      )
      .all(sessionId, cursor, pageSize(limit, 256)) as RuntimeRow[];
    return rows.map((row) => parseEntry(rowText(row, "data_json")));
  }

  /** Reads one append-order page and its leaf from a single view, without loading a Pi Host. */
  public entryPage(sessionId: string, since?: string, limit = 100) {
    const size = pageSize(limit, 256);
    return this.sql.database.client
      .transaction(() => {
        const leafId = this.latestEntryId(sessionId);
        const cursor = since === undefined ? 0n : this.entryRecordId(sessionId, since);
        const rows = this.sql
          .statement(
            `SELECT ${nativeEntryPageColumns()} FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND id > ? ORDER BY id LIMIT ?`,
          )
          .iterate(sessionId, cursor, size + 1);
        const page = new NativeEntryPage(sessionId);
        let count = 0;
        let last: string | null = null;
        let more = false;
        for (const value of rows) {
          const row = value as RuntimeRow;
          if (count === size) {
            more = true;
            break;
          }
          page.append(row);
          last = rowText(row, "entry_id");
          count += 1;
        }
        return {
          ...page.result(),
          leafId,
          nextCursor: more ? last : null,
        };
      })
      .deferred();
  }

  /**
   * 按物理记录顺序读取指定会话最后提交的 Pi Entry ID。
   * @param sessionId - 已登记的会话 ID。
   * @returns 原生 Entry ID；尚无 Entry 时返回 null，忽略公开事件。
   * @throws {ApiServiceError} 会话不存在。
   */
  public latestEntryId(sessionId: string): string | null {
    const row = this.sql.get(
      `SELECT (
        SELECT run_event.entry_id FROM run_event
        WHERE session_id = session.session_id AND run_event.entry_id IS NOT NULL ORDER BY id DESC LIMIT 1
      ) AS leaf_id FROM session WHERE session_id = ?`,
      sessionId,
    );
    if (!row) throw new ApiServiceError("SESSION_NOT_FOUND", "会话不存在。");
    return rowNullableText(row, "leaf_id");
  }

  public latestRecordId(sessionId: string): string | null {
    const row = this.sql.get(
      "SELECT id FROM run_event WHERE session_id = ? ORDER BY id DESC LIMIT 1",
      sessionId,
    );
    return row ? rowInteger(row, "id").toString() : null;
  }

  public latestEventSeq(sessionId: string, runId: string): string | null {
    const row = this.sql.get(
      "SELECT seq FROM run_event WHERE session_id = ? AND run_id = ? AND seq IS NOT NULL ORDER BY seq DESC LIMIT 1",
      sessionId,
      runId,
    );
    return row ? rowInteger(row, "seq").toString() : null;
  }

  /**
   * 从各 Pi Entry 类型及公开序号的索引尾部合并 Run 记录水位，不扫描增量。
   * 写入边界保证这两类覆盖全部 Run 记录，且公开序号与记录 ID 按追加顺序递增。
   * @returns 最新记录 ID；该 Run 尚无记录时返回 null。
   */
  public latestRunRecordId(sessionId: string, runId: string): string | null {
    const row = this.sql.get(latestRunRecord, { sessionId, runId });
    return row && row["id"] !== null ? rowInteger(row, "id").toString() : null;
  }

  /** Reads the unique input/result locator through ordinary invocation columns. */
  public binding(
    sessionId: string,
    invocationId: string,
    type: string,
  ): SessionRuntimeEvent | null {
    if (!["tool.created", "tool.input_committed", "tool.result_committed"].includes(type))
      throw inconsistent("不支持的调用正文关联类型。");
    const row = this.sql.get(
      "SELECT * FROM run_event WHERE session_id = ? AND tool_invocation_id = ? AND type = ?",
      sessionId,
      invocationId,
      type,
    );
    return row ? publicEventFromRow(row) : null;
  }

  /** Reads the three immutable body associations for a bounded set of current-runtime calls. */
  public invocationBindings(
    sessionId: string,
    invocationIds: readonly string[],
  ): SessionRuntimeEvent[] {
    const ids = [...new Set(invocationIds)];
    if (ids.length > 100) throw inconsistent("调用关联批量读取超出数量上限。");
    if (!ids.length) return [];
    const rows = this.sql
      .statement(
        `SELECT * FROM run_event WHERE session_id = ?
       AND tool_invocation_id IN (SELECT value FROM json_each(?))
       AND type IN ('tool.created', 'tool.input_committed', 'tool.result_committed')`,
      )
      .all(sessionId, JSON.stringify(ids)) as RuntimeRow[];
    return rows.map(publicEventFromRow);
  }

  /** 按游标回放并限制条数及字节；会话级查询复用通用记录索引，在 SQL 中筛选公开事件。 */
  public eventsAfter(input: {
    sessionId: string;
    runId?: string;
    after?: string;
    limit?: number;
    maxBytes?: number;
  }): { events: SessionRuntimeEvent[]; nextCursor: string | null } {
    const after = this.checkedEventCursor(input.sessionId, input.runId, input.after ?? "0");
    const runScoped = input.runId !== undefined;
    const query = runScoped
      ? "SELECT * FROM run_event WHERE session_id = ? AND run_id = ? AND seq IS NOT NULL AND seq > ? ORDER BY seq LIMIT ?"
      : `SELECT * FROM run_event WHERE session_id = ? AND type IN (${publicTypes}) AND id > ? ORDER BY id LIMIT ?`;
    const limit = pageSize(input.limit ?? 100, 256);
    const parameters = runScoped
      ? [input.sessionId, input.runId, after, limit + 1]
      : [input.sessionId, after, limit + 1];
    const events: SessionRuntimeEvent[] = [];
    let bytes = 0;
    let more = false;
    for (const value of this.sql.statement(query).iterate(...parameters)) {
      const row = value as RuntimeRow;
      const size = Buffer.byteLength(rowText(row, "data_json"));
      if (events.length === limit || bytes + size > (input.maxBytes ?? RUNTIME_PAGE_BYTE_LIMIT)) {
        if (!events.length) throw new ApiServiceError("STORAGE_BACKPRESSURE", "事件超出读取预算。");
        more = true;
        break;
      }
      events.push(publicEventFromRow(row));
      bytes += size;
    }
    const last = events.at(-1);
    return { events, nextCursor: more && last ? (runScoped ? last.seq : last.id) : null };
  }

  private entryRecordId(sessionId: string, entryId: string): bigint {
    const row = this.sql.get(
      "SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?",
      sessionId,
      entryId,
    );
    if (!row) throw new ApiServiceError("SESSION_ENTRY_CURSOR_INVALID", "Entry 游标无效。");
    return rowInteger(row, "id");
  }

  /** Validates a cursor's decimal form, bounds and Session/Run ownership without restoring Pi. */
  public checkedEventCursor(sessionId: string, runId: string | undefined, cursor: string): bigint {
    const parsed = runtimeCursorSchema.safeParse(cursor);
    const code = runId === undefined ? "EVENT_CURSOR_INVALID" : "RUN_CURSOR_INVALID";
    if (!parsed.success) throw new ApiServiceError(code, "事件游标格式无效。");
    const value = BigInt(parsed.data);
    if (runId !== undefined) {
      if (!this.getRun(sessionId, runId))
        throw new ApiServiceError("RUN_NOT_FOUND", "Run 不存在。");
      if (value > BigInt(this.latestEventSeq(sessionId, runId) ?? "0"))
        throw new ApiServiceError(code, "事件游标超出当前 Run 水位。");
    } else if (value !== 0n) {
      const row = this.sql.get("SELECT session_id FROM run_event WHERE id = ?", value);
      if (!row || rowText(row, "session_id") !== sessionId)
        throw new ApiServiceError(code, "事件游标不属于当前会话。");
    }
    return value;
  }
}

/** 将存储行校验并投影为公开事件；字段或正文格式无效时抛错。 */
export function publicEventFromRow(row: RuntimeRow): SessionRuntimeEvent {
  const type = rowText(row, "type");
  const data: unknown = JSON.parse(rowText(row, "data_json"));
  return sessionRuntimeEventSchema.parse({
    id: rowInteger(row, "id").toString(),
    sessionId: rowText(row, "session_id"),
    runId: rowNullableText(row, "run_id"),
    toolInvocationId: rowNullableText(row, "tool_invocation_id"),
    seq: row["seq"] === null ? null : rowInteger(row, "seq").toString(),
    type,
    createdAt: rowTime(row, "created_at"),
    data,
  });
}

function parseEntry(json: string): SessionEntry {
  const value: unknown = JSON.parse(json);
  piSessionEntrySchema.parse(value);
  return value as SessionEntry;
}

function isHeader(value: unknown, sessionId: string): value is SessionHeader {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const header = value as Record<string, unknown>;
  return (
    header["type"] === "session" &&
    header["id"] === sessionId &&
    typeof header["version"] === "number" &&
    typeof header["timestamp"] === "string" &&
    typeof header["cwd"] === "string"
  );
}

function pageSize(value: number, maximum: number): number {
  if (!Number.isInteger(value) || value < 1 || value > maximum)
    throw new ApiServiceError("INVALID_REQUEST", "分页大小无效。");
  return value;
}
