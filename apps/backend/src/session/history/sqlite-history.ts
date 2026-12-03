import {
  CONTINUATION_ENTRY_TYPE,
  QUOTED_USER_ENTRY_TYPE,
  analyzeContinuationBranch,
  type ContinuationBranchEntry,
  type SessionHistory,
} from "@meerkat/protocol";
import { piEntryTypeSql } from "../../storage/run-event-type.js";
import { ApiServiceError } from "../../server/errors.js";
import {
  inconsistent,
  rowInteger,
  rowNullableText,
  rowText,
  type RuntimeRow,
} from "../runtime/runtime-sql.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import { NativeEntryPage, nativeEntryPageColumns } from "./native-entry-page.js";
import {
  HistoryCursors,
  invalidHistoryCursor,
  type HistoryContinuationSpan,
} from "./history-cursor.js";

const HISTORY_PAGE_SIZE = 100;
const HISTORY_BYTE_LIMIT = 8 * 1024 * 1024;
const ancestorPath = `WITH RECURSIVE path(record_id, entry_id, parent_id, depth) AS (
  SELECT id, run_event.entry_id, run_event.parent_entry_id, 0
  FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?
  UNION ALL
  SELECT body.id, body.entry_id, body.parent_entry_id, path.depth + 1
  FROM path JOIN run_event AS body
    ON body.session_id = ? AND body.entry_id IS NOT NULL AND body.entry_id = path.parent_id AND body.id < path.record_id
  WHERE path.entry_id <> ?
)`;
const continuationPath = `WITH RECURSIVE path(record_id, entry_id, parent_id, pi_type, role, custom_type, reached_first) AS (
  SELECT id, run_event.entry_id, run_event.parent_entry_id,
    ${piEntryTypeSql("run_event")}, json_extract(data_json, '$.message.role'),
    json_extract(data_json, '$.customType'), run_event.entry_id = @firstId
  FROM run_event WHERE session_id = @sessionId AND run_event.entry_id IS NOT NULL AND run_event.entry_id = @leafId
  UNION ALL
  SELECT body.id, body.entry_id, body.parent_entry_id,
    ${piEntryTypeSql("body")}, json_extract(body.data_json, '$.message.role'),
    json_extract(body.data_json, '$.customType'), path.reached_first OR body.entry_id = @firstId
  FROM path JOIN run_event AS body
    ON body.session_id = @sessionId AND body.entry_id IS NOT NULL AND body.entry_id = path.parent_id AND body.id < path.record_id
  WHERE NOT (path.reached_first AND (
    (path.pi_type = 'message' AND path.role NOT IN ('assistant', 'toolResult')) OR
    (path.pi_type = 'custom_message' AND path.custom_type <> 'custom.continuation') OR
    path.pi_type IN ('compaction', 'branch_summary')))
) SELECT * FROM path`;

/** Branch windows read only their native bodies; ancestry checks never instantiate an Agent or load all JSON. */
export class SqliteSessionHistory {
  private readonly cursors: HistoryCursors;

  public constructor(private readonly storage: SessionRuntimeStorage) {
    this.cursors = new HistoryCursors(storage.sql.database.client);
  }

  /** Returns a pinned branch window with cursor membership, adjacent markers and continuation proof preserved. */
  public page(sessionId: string, before?: string, requestedLeaf?: string): SessionHistory {
    return this.storage.sql.database.client
      .transaction(() => {
        const currentLeafId = this.storage.latestEntryId(sessionId);
        const cursor = before === undefined ? null : this.cursors.decode(sessionId, before);
        if (cursor && requestedLeaf !== undefined && requestedLeaf !== cursor.leafId)
          invalidHistoryCursor();
        const leafId = cursor?.leafId ?? requestedLeaf ?? currentLeafId;
        if (leafId !== null && !this.entryLink(sessionId, leafId)) invalidHistoryCursor();
        let anchor = leafId;
        if (cursor) {
          const boundary = this.entryLink(sessionId, cursor.beforeId);
          if (!boundary || rowNullableText(boundary, "parent_id") !== cursor.anchorId)
            invalidHistoryCursor();
          anchor = cursor.anchorId;
        }
        if (anchor === null)
          return { entries: [], leafId, nextCursor: null, leadingContinuation: null };
        const rows = this.storage.sql
          .statement(
            `${ancestorPath.replace("WHERE path.entry_id <> ?", "WHERE path.entry_id <> ? AND path.depth < ?")}
        SELECT ${nativeEntryPageColumns("body")} FROM path
        JOIN run_event AS body ON body.id = path.record_id ORDER BY path.depth LIMIT ?`,
          )
          .iterate(sessionId, anchor, sessionId, "", HISTORY_PAGE_SIZE + 2, HISTORY_PAGE_SIZE + 3);
        const newestFirst: RuntimeRow[] = [];
        let expected: string | null = anchor;
        for (const value of rows) {
          const row = value as RuntimeRow;
          if (rowText(row, "entry_id") !== expected) throw inconsistent("历史分支父链不连续。");
          expected = rowNullableText(row, "parent_id");
          newestFirst.push(row);
        }
        if (newestFirst.length < HISTORY_PAGE_SIZE + 3 && expected !== null)
          throw inconsistent("历史分支父节点缺失或物理顺序无效。");
        let count = Math.min(HISTORY_PAGE_SIZE, newestFirst.length);
        const first = newestFirst[count - 1];
        if (
          first?.["pi_type"] === "custom" &&
          first["custom_type"] === QUOTED_USER_ENTRY_TYPE &&
          newestFirst[count]
        ) {
          count += 1;
        }
        if (newestFirst[count]?.["pi_type"] === "custom") count += 1;
        const selected = newestFirst.slice(0, count).reverse();
        const boundary = selected[0];
        if (!boundary) throw inconsistent("历史分支正文缺失。");
        const boundaryId = rowText(boundary, "entry_id");
        const parentId = rowNullableText(boundary, "parent_id");
        const recordId = rowInteger(boundary, "record_id");
        if (!leafId) throw inconsistent("历史边界身份缺失。");
        const span = this.continuation(
          sessionId,
          leafId,
          boundaryId,
          recordId,
          cursor?.continuation,
        );
        const proof = span.group;
        const page = new NativeEntryPage(sessionId);
        for (const row of selected) page.append(row);
        return {
          ...page.result(),
          leafId,
          nextCursor:
            parentId === null
              ? null
              : this.cursors.encode({
                  version: 1,
                  sessionId,
                  leafId,
                  beforeId: boundaryId,
                  anchorId: parentId,
                  continuation: span,
                }),
          leadingContinuation:
            proof && !selected.some((row) => row["entry_id"] === proof.rootEntryId) ? proof : null,
        };
      })
      .deferred();
  }

  private entryLink(sessionId: string, id: string): RuntimeRow | undefined {
    return this.storage.sql.get(
      "SELECT run_event.parent_entry_id AS parent_id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?",
      sessionId,
      id,
    );
  }

  /** Reuses the signed display span; crossing it analyzes only its older prefix, never the fixed leaf again. */
  private continuation(
    sessionId: string,
    leafId: string,
    firstId: string,
    firstRecordId: bigint,
    previous?: HistoryContinuationSpan,
  ): HistoryContinuationSpan {
    if (previous && firstRecordId >= BigInt(previous.firstRecordId)) return previous;
    if (
      !previous &&
      !this.storage.sql.get(
        `SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL
        AND run_event.type = 'custom.continuation' LIMIT 1`,
        sessionId,
      )
    ) {
      // With no marker anywhere in this immutable prefix, no ancestor body needs group analysis.
      const oldest = this.storage.sql.get(
        "SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL ORDER BY id LIMIT 1",
        sessionId,
      );
      if (!oldest) throw inconsistent("历史分支没有原生记录。");
      return { firstRecordId: rowInteger(oldest, "id").toString(), previousId: null, group: null };
    }
    const tailId = previous ? previous.previousId : leafId;
    if (tailId === null) throw inconsistent("历史页超出已验证的祖先范围。");
    const rows = this.storage.sql
      .statement(continuationPath)
      .iterate({ sessionId, leafId: tailId, firstId });
    let found = false;
    let resetReached = false;
    const relevant: RuntimeRow[] = [];
    let expected: string | null = tailId;
    for (const value of rows) {
      const row = value as RuntimeRow;
      const id = rowText(row, "entry_id");
      if (id !== expected) throw inconsistent("续写分组父链不连续。");
      expected = rowNullableText(row, "parent_id");
      const reset = resetsContinuation(row);
      if (id === firstId) found = true;
      if (!found && reset) {
        relevant.length = 0;
        continue;
      }
      relevant.push(row);
      if (found && reset) {
        resetReached = true;
        break;
      }
    }
    if (!found) throw inconsistent("历史页首不属于固定分支。");
    if (!resetReached && expected !== null)
      throw inconsistent("续写分组父节点缺失或物理顺序无效。");
    const ordered = relevant.reverse();
    const groups = relevant.some((row) => row["custom_type"] === CONTINUATION_ENTRY_TYPE)
      ? analyzeContinuationBranch(this.continuationEntries(sessionId, ordered)).groups
      : new Map<string, never>();
    const group = groups.get(firstId) ?? null;
    let start = ordered.findIndex((row) => row["entry_id"] === firstId);
    while (start > 0) {
      const older = ordered[start - 1];
      if (
        !older ||
        (groups.get(rowText(older, "entry_id"))?.rootEntryId ?? null) !==
          (group?.rootEntryId ?? null)
      )
        break;
      start -= 1;
    }
    const first = ordered[start];
    if (!first) throw inconsistent("续写分组范围缺失。");
    return {
      firstRecordId: rowInteger(first, "record_id").toString(),
      previousId: rowNullableText(first, "parent_id"),
      group,
    };
  }

  private continuationEntries(
    sessionId: string,
    rows: readonly RuntimeRow[],
  ): ContinuationBranchEntry[] {
    const statement = this.storage.sql.statement(
      `SELECT id AS record_id, json_object(
        'id', run_event.entry_id, 'parentId', run_event.parent_entry_id,
        'type', ${piEntryTypeSql("run_event")}, 'customType', json_extract(data_json, '$.customType'),
        'display', json_extract(data_json, '$.display'), 'details', CASE
          WHEN run_event.type = 'custom.continuation'
          THEN json_extract(data_json, '$.details') ELSE NULL END,
        'data', CASE WHEN run_event.type = 'custom.response.stop'
          THEN json_extract(data_json, '$.data') ELSE NULL END,
        'message', json_object('role', json_extract(data_json, '$.message.role'),
          'stopReason', json_extract(data_json, '$.message.stopReason'),
          'toolCallId', json_extract(data_json, '$.message.toolCallId'),
          'toolName', json_extract(data_json, '$.message.toolName'),
          'content', json(COALESCE((SELECT json_group_array(json_object('type', 'toolCall',
            'id', json_extract(block.value, '$.id'), 'name', json_extract(block.value, '$.name'), 'arguments', json('{}')))
            FROM json_each(CASE WHEN json_type(data_json, '$.message.content') = 'array'
              THEN json_extract(data_json, '$.message.content') ELSE '[]' END) AS block
            WHERE json_extract(block.value, '$.type') = 'toolCall'), '[]')))) AS projection
        FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL
          AND id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))`,
    );
    const entries: ContinuationBranchEntry[] = [];
    let bytes = 0;
    for (let offset = 0; offset < rows.length; offset += 256) {
      const batch = rows.slice(offset, offset + 256);
      const found = new Map<string, ContinuationBranchEntry>();
      for (const value of statement.iterate(
        sessionId,
        JSON.stringify(batch.map((row) => String(row["record_id"]))),
      )) {
        const row = value as RuntimeRow;
        const json = rowText(row, "projection");
        bytes += Buffer.byteLength(json);
        if (bytes > HISTORY_BYTE_LIMIT)
          throw new ApiServiceError("STORAGE_BACKPRESSURE", "续写分组投影超出读取预算。");
        const entry = JSON.parse(json) as Omit<ContinuationBranchEntry, "display"> & {
          display: unknown;
        };
        // SQLite JSON represents booleans extracted into json_object as 0/1.
        const { display, ...safe } = entry;
        found.set(
          String(row["record_id"]),
          display === 0 || display === 1 ? { ...safe, display: display === 1 } : safe,
        );
      }
      for (const row of batch) {
        const entry = found.get(String(row["record_id"]));
        if (!entry) throw inconsistent("续写分组投影正文缺失。");
        entries.push(entry);
      }
    }
    return entries;
  }
}

function resetsContinuation(row: RuntimeRow): boolean {
  const type = row["pi_type"];
  return (
    (type === "message" && row["role"] !== "assistant" && row["role"] !== "toolResult") ||
    (type === "custom_message" && row["custom_type"] !== CONTINUATION_ENTRY_TYPE) ||
    type === "compaction" ||
    type === "branch_summary"
  );
}
