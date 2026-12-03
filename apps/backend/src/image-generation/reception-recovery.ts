import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";

/** Existing end facts or canonical result bindings need no native append; probe only this request's indexed metadata. */
export function imageRequestNeedsRecovery(
  storage: SessionRuntimeStorage,
  sessionId: string,
  requestId: string,
): boolean {
  const receipt = storage.sql.get(
    `SELECT json_extract(data_json, '$.data.toolInvocationId') AS invocation_id FROM run_event
    WHERE session_id = ? AND run_event.entry_id IS NOT NULL
      AND run_event.type = 'custom.image.request.reception'
      AND data_id = ?
      AND json_extract(data_json, '$.data.sessionId') = ? ORDER BY id DESC LIMIT 1`,
    sessionId,
    requestId,
    sessionId,
  );
  if (
    typeof receipt?.["invocation_id"] === "string" &&
    storage.sql.get(
      `SELECT id FROM run_event WHERE session_id = ? AND tool_invocation_id = ?
      AND type = 'tool.result_committed' LIMIT 1`,
      sessionId,
      receipt["invocation_id"],
    )
  )
    return false;
  return !storage.sql.get(
    `SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL
      AND run_event.type = 'custom.image.request.end'
      AND data_id = ?
      LIMIT 1`,
    sessionId,
    requestId,
  );
}
