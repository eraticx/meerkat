import {
  PLAN_EXECUTION_ENTRY_TYPE,
  planDocumentEntrySchema,
  planExecutionDetailsSchema,
  type SessionPlan,
  type SessionPlanPage,
} from "@meerkat/protocol";
import { NativeSessionQueries } from "../history/native-queries.js";
import { PlanPageCursors, type PlanPageCursor } from "./plan-page-cursor.js";
import { readPlanRevisionChunk } from "./plan-projection.js";
import { inconsistent, rowInteger, rowText, type RuntimeRow } from "../runtime/runtime-sql.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import { ApiServiceError } from "../../server/errors.js";

const scanLimit = 64;

/**
 * Reads plan metadata in bounded document/ancestor windows at a fixed watermark and leaf.
 * Revisions are resolved by plan ID; a page can advance over only revisions or non-plan ancestors.
 * Callers hold the owning product read view; no Pi Host or Session-wide document list is constructed.
 */
export function readSessionPlanPage(
  storage: SessionRuntimeStorage,
  sessionId: string,
  leafId: string | null,
  cursor?: string,
): SessionPlanPage {
  const cursors = new PlanPageCursors(storage.sql.database.client);
  const position = cursor
    ? cursors.decode(sessionId, cursor)
    : initialPosition(storage, sessionId, leafId);
  if (position.executionQuery)
    throw new ApiServiceError("SESSION_ENTRY_CURSOR_INVALID", "计划目录不能使用实施状态游标。");
  const plans: SessionPlan[] = [];
  let documentAfter = position.documentAfter;
  let pendingDocument = position.pendingDocument;
  let revisionBudget = scanLimit;
  const firstRecords = new Map<string, string | null>();
  const resolveDocument = () => {
    while (pendingDocument !== null && revisionBudget > 0) {
      const pending = pendingDocument;
      const chunk = readPlanRevisionChunk(
        storage,
        sessionId,
        pending.planId,
        pending.phase,
        position.atRecordId,
        pending.after,
        revisionBudget,
      );
      revisionBudget -= chunk.scanned;
      if (chunk.nextAfter !== null) {
        pendingDocument = { ...pending, after: chunk.nextAfter };
        return;
      }
      pendingDocument = null;
      if (pending.phase === "ASC") {
        const first = chunk.revision?.recordId.toString() ?? null;
        firstRecords.set(pending.planId, first);
        if (first === pending.recordId)
          pendingDocument = { ...pending, phase: "DESC", after: null };
      } else {
        if (!chunk.revision) throw inconsistent("计划首次及最新有效元数据不一致。");
        plans.push(chunk.revision.plan);
      }
    }
  };
  resolveDocument();
  if (documentAfter !== null && pendingDocument === null && revisionBudget > 0) {
    const rows = storage.sql.statement(
      `SELECT id,
         CASE WHEN length(CAST(json_quote(json_extract(data_json, '$.data')) AS BLOB)) <= 4096
           THEN json_quote(json_extract(data_json, '$.data')) END AS metadata_json FROM run_event
       WHERE session_id = ? AND run_event.entry_id IS NOT NULL
         AND run_event.type = 'custom.plan.doc'
         AND id > ? AND id <= ? ORDER BY id LIMIT ?`,
    );
    let scanned = 0;
    let more = false;
    for (const value of rows.iterate(
      sessionId,
      BigInt(documentAfter),
      BigInt(position.atRecordId),
      scanLimit + 1,
    )) {
      if (scanned === scanLimit) {
        more = true;
        break;
      }
      const row = value as RuntimeRow;
      documentAfter = rowInteger(row, "id").toString();
      scanned += 1;
      if (typeof row["metadata_json"] !== "string") continue;
      const candidate = planDocumentEntrySchema.safeParse(
        JSON.parse(rowText(row, "metadata_json")),
      );
      if (!candidate.success) continue;
      const planId = candidate.data.plan.id;
      const first = firstRecords.get(planId);
      if (first !== undefined && first !== documentAfter) continue;
      pendingDocument = {
        recordId: documentAfter,
        planId,
        phase: first === documentAfter ? "DESC" : "ASC",
        after: null,
      };
      resolveDocument();
      if (pendingDocument !== null || revisionBudget === 0) {
        // The current document stays in the signed fallback state; later candidates are read on another page.
        more = true;
        break;
      }
    }
    if (!more) documentAfter = null;
  }

  const planExecutions: SessionPlanPage["planExecutions"] = [];
  let executionAnchor = position.executionAnchor;
  let scanned = 0;
  for (const link of new NativeSessionQueries(storage).ancestors(sessionId, executionAnchor)) {
    if (BigInt(link.recordId) > BigInt(position.atRecordId))
      throw inconsistent("计划实施祖先超出固定水位。");
    executionAnchor = link.parentId;
    if (link.type === "custom_message" && link.customType === PLAN_EXECUTION_ENTRY_TYPE) {
      const row = storage.sql.get(
        `SELECT json_extract(data_json, '$.display') AS display,
          CASE WHEN length(CAST(json_quote(json_extract(data_json, '$.details')) AS BLOB)) <= 4096
            THEN json_quote(json_extract(data_json, '$.details')) END AS metadata_json
          FROM run_event WHERE session_id = ? AND id = ? AND run_event.entry_id IS NOT NULL`,
        sessionId,
        BigInt(link.recordId),
      );
      if (!row) throw inconsistent("计划实施原生记录缺失。");
      if (row["display"] !== 1n && typeof row["metadata_json"] === "string") {
        const parsed = planExecutionDetailsSchema.safeParse(
          JSON.parse(rowText(row, "metadata_json")),
        );
        if (parsed.success) planExecutions.push(parsed.data);
      }
    }
    if (++scanned === scanLimit) break;
  }
  const next = { ...position, documentAfter, executionAnchor, pendingDocument };
  return {
    sessionId,
    atRecordId: position.atRecordId,
    leafId: position.leafId,
    plans,
    // Older pages precede these versions when the client merges the complete branch membership.
    planExecutions: [
      ...new Map(
        planExecutions.reverse().map((value) => [`${value.planId}:${value.revision}`, value]),
      ).values(),
    ],
    nextCursor:
      documentAfter === null && executionAnchor === null && pendingDocument === null
        ? null
        : cursors.encode(next),
  };
}

function initialPosition(
  storage: SessionRuntimeStorage,
  sessionId: string,
  leafId: string | null,
): PlanPageCursor {
  // 空会话没有事件，零表示当前快照位于第一条记录之前。
  const atRecordId = storage.latestRecordId(sessionId) ?? "0";
  const hasExecutions = storage.sql.get(
    `SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL
      AND run_event.type = 'custom.plan.execute' LIMIT 1`,
    sessionId,
  );
  return {
    sessionId,
    atRecordId,
    leafId,
    documentAfter: "0",
    executionAnchor: hasExecutions ? leafId : null,
    pendingDocument: null,
  };
}
