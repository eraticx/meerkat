import {
  PLAN_EXECUTION_ENTRY_TYPE,
  planExecutionDetailsSchema,
  type SessionPlanExecutionPage,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import { NativeSessionQueries } from "../history/native-queries.js";
import { PlanPageCursors, type PlanPageCursor } from "./plan-page-cursor.js";
import { inconsistent, rowText } from "../runtime/runtime-sql.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";

/**
 * Proves one version's acceptance in at most 64 ancestors per read, without enumerating the plan catalog.
 * Signed continuations pin the Session, version, watermark and original branch; callers hold a read view.
 */
export function readPlanExecutionStatus(
  storage: SessionRuntimeStorage,
  sessionId: string,
  leafId: string | null,
  planId: string,
  revision: string,
  cursor?: string,
): SessionPlanExecutionPage {
  const cursors = new PlanPageCursors(storage.sql.database.client);
  const position = cursor
    ? cursors.decode(sessionId, cursor)
    : initialPosition(storage, sessionId, leafId, planId, revision);
  if (
    position.executionQuery?.planId !== planId ||
    position.executionQuery.revision !== revision ||
    position.documentAfter !== null ||
    position.pendingDocument !== null
  )
    throw new ApiServiceError("SESSION_ENTRY_CURSOR_INVALID", "计划实施状态游标不属于当前版本。");
  let executionAnchor = position.executionAnchor;
  let accepted = false;
  let scanned = 0;
  for (const link of new NativeSessionQueries(storage).ancestors(sessionId, executionAnchor)) {
    if (BigInt(link.recordId) > BigInt(position.atRecordId))
      throw inconsistent("计划实施证明超出固定水位。");
    executionAnchor = link.parentId;
    if (link.type === "custom_message" && link.customType === PLAN_EXECUTION_ENTRY_TYPE) {
      const row = storage.sql.get(
        `SELECT CASE WHEN length(CAST(json_quote(json_extract(data_json, '$.details')) AS BLOB)) <= 4096
           THEN json_quote(json_extract(data_json, '$.details')) END AS metadata_json
         FROM run_event WHERE session_id = ? AND id = ? AND run_event.entry_id IS NOT NULL
           AND json_extract(data_json, '$.display') IS NOT 1`,
        sessionId,
        BigInt(link.recordId),
      );
      if (row && typeof row["metadata_json"] === "string") {
        const parsed = planExecutionDetailsSchema.safeParse(
          JSON.parse(rowText(row, "metadata_json")),
        );
        accepted =
          parsed.success && parsed.data.planId === planId && parsed.data.revision === revision;
        if (accepted) break;
      }
    }
    if (++scanned === 64) break;
  }
  return {
    sessionId,
    planId,
    revision,
    leafId: position.leafId,
    atRecordId: position.atRecordId,
    accepted,
    nextCursor:
      !accepted && executionAnchor !== null
        ? cursors.encode({ ...position, executionAnchor })
        : null,
  };
}

function initialPosition(
  storage: SessionRuntimeStorage,
  sessionId: string,
  leafId: string | null,
  planId: string,
  revision: string,
): PlanPageCursor {
  // 尚无事件的会话使用空水位，目标版本不会存在实施候选。
  const atRecordId = storage.latestRecordId(sessionId) ?? "0";
  const hasExecutions = storage.sql.get(
    `SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL
      AND run_event.type = 'custom.plan.execute'
      AND data_id = ?
      AND json_extract(data_json, '$.details.revision') = ?
      AND json_extract(data_json, '$.display') IS NOT 1 AND id <= ? LIMIT 1`,
    sessionId,
    planId,
    revision,
    BigInt(atRecordId),
  );
  return {
    sessionId,
    atRecordId,
    leafId,
    executionQuery: { planId, revision },
    executionAnchor: hasExecutions ? leafId : null,
    documentAfter: null,
    pendingDocument: null,
  };
}
