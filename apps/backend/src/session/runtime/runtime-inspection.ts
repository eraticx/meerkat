import { z } from "zod";
import {
  runtimeCursorSchema,
  sessionEntryReferenceSchema,
  SESSION_ENTRY_CHUNK_BYTE_LIMIT,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import { PI_ENTRY_RECORD_TYPES } from "../../storage/run-event-type.js";
import { approvalFromRow } from "./runtime-approvals.js";
import { rowInteger, rowNullableText, type RuntimeRow } from "./runtime-sql.js";
import type { SessionRuntimeStorage } from "./runtime-storage.js";
import { NativeEntryPage, nativeEntryPageColumns } from "../history/native-entry-page.js";

const approvalCursorSchema = z
  .object({
    version: z.literal(1),
    sessionId: z.string(),
    runId: z.string(),
    requestRecordId: runtimeCursorSchema,
  })
  .strict();

// 已登记类型和两种外部 Custom 类别各取有界候选，最终页才读取正文。
const runEntryPage = `WITH candidates AS (
  ${PI_ENTRY_RECORD_TYPES.map(
    (type) => `SELECT id FROM (
    SELECT id FROM run_event WHERE session_id = @sessionId AND run_id = @runId
      AND type = '${type}' AND id > @after ORDER BY id LIMIT @limit
  )`,
  ).join(" UNION ALL ")}
), selected AS MATERIALIZED (
  SELECT id FROM candidates ORDER BY id LIMIT @limit
) SELECT ${nativeEntryPageColumns("body")} FROM selected
  JOIN run_event AS body ON body.id = selected.id ORDER BY body.id`;

/** Bounded native/approval inspection; callers pin the page and control facts with storage.readView(). */
export class RuntimeInspection {
  public constructor(private readonly storage: SessionRuntimeStorage) {}

  /** Returns a committed native body's immutable locator without reading or encoding its message content. */
  public entryReference(sessionId: string, entryId: string) {
    const row = this.storage.sql.get(
      `SELECT id, run_event.parent_entry_id AS parent_id, length(CAST(data_json AS BLOB)) AS byte_length
      FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?`,
      sessionId,
      entryId,
    );
    if (!row) throw new ApiServiceError("SESSION_ENTRY_NOT_FOUND", "正文不存在。");
    return sessionEntryReferenceSchema.parse({
      sessionId,
      id: entryId,
      parentId: rowNullableText(row, "parent_id"),
      recordId: rowInteger(row, "id").toString(),
      byteLength: Number(rowInteger(row, "byte_length")),
    });
  }

  /** Reads at most 256 KiB by Entry index without decoding the full native body in JavaScript. */
  public entryChunk(sessionId: string, entryId: string, offset: number) {
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new ApiServiceError("INVALID_REQUEST", "正文偏移无效。");
    const row = this.storage.sql.get(
      `SELECT id, length(CAST(data_json AS BLOB)) AS byte_length,
       substr(CAST(data_json AS BLOB), ?, ${SESSION_ENTRY_CHUNK_BYTE_LIMIT}) AS chunk FROM run_event
       WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?`,
      offset + 1,
      sessionId,
      entryId,
    );
    if (!row) throw new ApiServiceError("SESSION_ENTRY_NOT_FOUND", "正文不存在。");
    const byteLength = Number(rowInteger(row, "byte_length"));
    if (offset >= byteLength) throw new ApiServiceError("INVALID_REQUEST", "正文偏移超出范围。");
    const chunk = row["chunk"];
    if (!(chunk instanceof Uint8Array) || !chunk.byteLength)
      throw new ApiServiceError("STORAGE_CONSISTENCY_ERROR", "正文分片无效。");
    const end = offset + chunk.byteLength;
    return {
      entryId,
      recordId: rowInteger(row, "id").toString(),
      offset,
      byteLength,
      data: Buffer.from(chunk).toString("base64"),
      nextOffset: end < byteLength ? end : null,
    };
  }

  /** 按类型索引分页读取 Run 原生正文，跳过模型增量，保持记录游标语义。 */
  public entries(sessionId: string, runId: string, cursor = "0", limit = 20) {
    this.requireRun(sessionId, runId);
    const after = runtimeCursorSchema.safeParse(cursor);
    if (!after.success) invalidCursor();
    const recordId = BigInt(after.data);
    if (
      recordId !== 0n &&
      !this.storage.sql.get(
        "SELECT id FROM run_event WHERE id = ? AND session_id = ? AND run_id = ? AND run_event.entry_id IS NOT NULL",
        recordId,
        sessionId,
        runId,
      )
    )
      invalidCursor();
    const rows = this.storage.sql
      .statement(runEntryPage)
      .iterate({ sessionId, runId, after: recordId, limit: pageLimit(limit) + 1 });
    const page = new NativeEntryPage(sessionId);
    let count = 0;
    let last: string | null = null;
    let more = false;
    for (const value of rows) {
      const row = value as RuntimeRow;
      if (count === limit) {
        more = true;
        break;
      }
      page.append(row);
      last = rowInteger(row, "record_id").toString();
      count += 1;
    }
    return { ...page.result(), nextCursor: more ? last : null };
  }

  /** Pages indexed approval requests, then joins saved decisions; unrelated tool calls/deltas are never the page source. */
  public approvals(sessionId: string, runId: string, cursor?: string, limit = 20) {
    this.requireRun(sessionId, runId);
    let after: z.infer<typeof approvalCursorSchema> | undefined;
    if (cursor !== undefined) {
      try {
        if (cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) invalidCursor();
        after = approvalCursorSchema.parse(
          JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown,
        );
        if (after.sessionId !== sessionId || after.runId !== runId) invalidCursor();
      } catch {
        invalidCursor();
      }
    }
    const rows = this.storage.sql
      .statement(
        `WITH request_page AS MATERIALIZED (
         SELECT id, session_id, run_id, tool_invocation_id FROM run_event
         WHERE session_id = ? AND run_id = ? AND type = 'approval.requested'
         ${after ? "AND id > ?" : ""}
         ORDER BY id LIMIT ?
       ) SELECT approval.*, invocation.tool_name, request.id AS request_record_id
       FROM request_page request
       LEFT JOIN tool_invocation invocation ON invocation.id = request.tool_invocation_id
         AND invocation.session_id = request.session_id AND invocation.run_id = request.run_id
       LEFT JOIN tool_approval approval ON approval.tool_invocation_id = invocation.id
       ORDER BY request.id`,
      )
      .all(
        sessionId,
        runId,
        ...(after ? [BigInt(after.requestRecordId)] : []),
        pageLimit(limit) + 1,
      ) as RuntimeRow[];
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      approvals: page.map(approvalFromRow),
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({
                version: 1,
                sessionId,
                runId,
                requestRecordId: rowInteger(last, "request_record_id").toString(),
              }),
            ).toString("base64url")
          : null,
    };
  }

  private requireRun(sessionId: string, runId: string): void {
    if (!this.storage.getRun(sessionId, runId))
      throw new ApiServiceError("RUN_NOT_FOUND", "Run 不存在。");
  }
}

function pageLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new ApiServiceError("INVALID_REQUEST", "分页大小必须为 1–100。");
  return limit;
}

function invalidCursor(): never {
  throw new ApiServiceError("RUN_CURSOR_INVALID", "Run 分页游标无效或查询范围已变化。");
}
