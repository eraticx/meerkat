import { z } from "zod";
import {
  runtimeRecordIdSchema,
  RUNTIME_PAGE_BYTE_LIMIT,
  type RunDraftPage,
  type SessionRuntimeEvent,
  type StreamPreview,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import { publicEventFromRow, type SessionRuntimeStorage } from "./runtime-storage.js";
import { rowInteger, rowText, type RuntimeRow } from "./runtime-sql.js";
import { MODEL_BOUNDARY_EVENT_TYPES } from "../../storage/run-event-index.js";

const cursorSchema = z
  .object({
    version: z.literal(1),
    sessionId: z.string(),
    runId: z.string(),
    responseKey: runtimeRecordIdSchema,
    through: runtimeRecordIdSchema,
    after: runtimeRecordIdSchema,
  })
  .strict();
type DraftCursor = z.infer<typeof cursorSchema>;

/**
 * Reads only one unfinished response, pinned at its snapshot watermark; later completion cannot change this page.
 * No Host is created. Type-index probes skip historical deltas; callers hold one storage read view.
 * @throws For invalid scope/cursors or a single delta exceeding the bounded page budget.
 */
export function readRunDraft(
  storage: SessionRuntimeStorage,
  sessionId: string,
  runId: string,
  cursor?: string,
): RunDraftPage | null {
  if (!storage.getRun(sessionId, runId)) throw new ApiServiceError("RUN_NOT_FOUND", "Run 不存在。");
  const state =
    cursor === undefined ? latestDraft(storage, sessionId, runId) : decodeCursor(cursor);
  if (!state) return null;
  if (state.sessionId !== sessionId || state.runId !== runId) invalidCursor();
  const request = storage.sql.get(
    "SELECT seq FROM run_event WHERE id = ? AND session_id = ? AND run_id = ? AND type = 'model.request_started' AND seq IS NOT NULL",
    BigInt(state.responseKey),
    sessionId,
    runId,
  );
  if (!request) invalidCursor();
  const start = rowInteger(request, "seq");
  const after = BigInt(state.after);
  const through = storage.checkedEventCursor(sessionId, runId, state.through);
  const throughRecord = storage.sql.get(
    "SELECT id FROM run_event WHERE session_id = ? AND run_id = ? AND seq IS NOT NULL AND seq = ?",
    sessionId,
    runId,
    through,
  );
  if (!throughRecord) invalidCursor();
  const startRecordId = BigInt(state.responseKey);
  const throughRecordId = rowInteger(throughRecord, "id");
  if (
    after < start ||
    after > through ||
    throughRecordId < startRecordId ||
    latestModelBoundary(storage, sessionId, runId, startRecordId, throughRecordId)
  )
    invalidCursor();
  const rows = storage.sql
    .statement(
      `SELECT * FROM run_event WHERE session_id = ? AND run_id = ? AND seq IS NOT NULL
      AND seq > ? AND seq <= ? AND type IN ('model.text_delta', 'model.reasoning_delta') ORDER BY seq LIMIT 101`,
    )
    .iterate(sessionId, runId, after, through);
  const deltas: StreamPreview[] = [];
  let bytes = 0;
  let last: SessionRuntimeEvent | undefined;
  let more = false;
  for (const value of rows) {
    const row = value as RuntimeRow;
    const size = Buffer.byteLength(rowText(row, "data_json"));
    if (deltas.length === 100 || bytes + size > RUNTIME_PAGE_BYTE_LIMIT) {
      if (!deltas.length)
        throw new ApiServiceError("STORAGE_BACKPRESSURE", "草稿片段超出读取预算。");
      more = true;
      break;
    }
    const event = publicEventFromRow(row);
    if (
      (event.type !== "model.text_delta" && event.type !== "model.reasoning_delta") ||
      event.data.responseKey !== state.responseKey
    )
      invalidCursor();
    deltas.push({ sessionId, runId, type: event.type, data: event.data });
    last = event;
    bytes += size;
  }
  return {
    sessionId,
    runId,
    responseKey: state.responseKey,
    latestEventSeq: state.through,
    deltas,
    nextCursor:
      more && last?.seq
        ? Buffer.from(JSON.stringify({ ...state, after: last.seq })).toString("base64url")
        : null,
  };
}

function latestDraft(
  storage: SessionRuntimeStorage,
  sessionId: string,
  runId: string,
): DraftCursor | null {
  const boundary = latestModelBoundary(storage, sessionId, runId);
  if (!boundary || rowText(boundary, "type") !== "model.request_started") return null;
  const through = storage.latestEventSeq(sessionId, runId);
  if (!through) invalidCursor();
  return {
    version: 1,
    sessionId,
    runId,
    through,
    responseKey: rowInteger(boundary, "id").toString(),
    after: rowInteger(boundary, "seq").toString(),
  };
}

/** 每种模型边界仅定位一次索引尾部；按记录范围保持旧快照的游标校验语义。 */
function latestModelBoundary(
  storage: SessionRuntimeStorage,
  sessionId: string,
  runId: string,
  afterRecordId = 0n,
  throughRecordId = 9223372036854775807n,
): RuntimeRow | null {
  let latest: RuntimeRow | null = null;
  for (const type of MODEL_BOUNDARY_EVENT_TYPES) {
    const row = storage.sql.get(
      `SELECT id, seq, type FROM run_event WHERE session_id = ? AND run_id = ?
        AND type = ? AND seq IS NOT NULL
        AND id > ? AND id <= ? ORDER BY id DESC LIMIT 1`,
      sessionId,
      runId,
      type,
      afterRecordId,
      throughRecordId,
    );
    if (row && (latest === null || rowInteger(row, "id") > rowInteger(latest, "id"))) latest = row;
  }
  return latest;
}

function decodeCursor(cursor: string): DraftCursor {
  try {
    if (cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) invalidCursor();
    return cursorSchema.parse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown,
    );
  } catch {
    return invalidCursor();
  }
}

function invalidCursor(): never {
  throw new ApiServiceError("RUN_CURSOR_INVALID", "草稿游标无效或不属于固定响应范围。");
}
