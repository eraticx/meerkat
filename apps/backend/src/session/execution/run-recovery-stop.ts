import {
  CONTINUATION_ENTRY_TYPE,
  PLAN_EXECUTION_ENTRY_TYPE,
  RESPONSE_STOP_ENTRY_TYPE,
} from "@meerkat/protocol";
import { piEntryTypeSql } from "../../storage/run-event-type.js";
import { inconsistent, rowNullableText, rowText } from "../runtime/runtime-sql.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";

/**
 * Locates an unmarked stop target only in the selected Run's nearest response path.
 * Reads structural fields through the Pi Entry index, never a whole Session or prior question body.
 */
export function recoveredRunStopTarget(
  storage: SessionRuntimeStorage,
  sessionId: string,
  runId: string,
  leafId: string | null,
): string | null {
  const marked = new Set<string>();
  const visited = new Set<string>();
  let cursor = leafId;
  while (cursor !== null) {
    if (visited.has(cursor)) throw inconsistent("停止目标的原生父链存在循环。");
    visited.add(cursor);
    const row = storage.sql.get(
      `SELECT run_id, run_event.parent_entry_id AS parent_id,
      ${piEntryTypeSql("run_event")} AS pi_type, json_extract(data_json, '$.message.role') AS role,
      json_extract(data_json, '$.customType') AS custom_type,
      json_extract(data_json, '$.data.targetEntryId') AS target_id
      FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?`,
      sessionId,
      cursor,
    );
    if (!row) throw inconsistent("停止目标的原生父链缺失。");
    const type = rowText(row, "pi_type");
    const custom = rowNullableText(row, "custom_type");
    const ownsRun = rowNullableText(row, "run_id") === runId;
    if (type === "custom" && custom === RESPONSE_STOP_ENTRY_TYPE && ownsRun) {
      const target = rowNullableText(row, "target_id");
      if (!target) throw inconsistent("已保存停止标记缺少目标。");
      marked.add(target);
    }
    if (
      (type === "message" && row["role"] === "assistant") ||
      (type === "custom_message" &&
        (custom === CONTINUATION_ENTRY_TYPE || custom === PLAN_EXECUTION_ENTRY_TYPE))
    )
      return ownsRun && !marked.has(cursor) ? cursor : null;
    if (type === "message" && row["role"] === "user") return null;
    if (type === "compaction" || type === "branch_summary") return null;
    cursor = rowNullableText(row, "parent_id");
  }
  return null;
}
