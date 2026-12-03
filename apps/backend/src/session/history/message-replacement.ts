import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { ATTACHMENT_ENTRY_TYPE, IMAGE_REQUEST_INTENT } from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import { NativeSessionQueries } from "./native-queries.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import type { RuntimeTransaction } from "../runtime/runtime-transaction.js";
import { inconsistent, rowText, type RuntimeRow } from "../runtime/runtime-sql.js";

/** Prepared deletion boundary; only accepted replacement inputs may commit it. */
export interface SessionReplacement {
  readonly targetId: string;
  readonly expectedLeaf: string | null;
  readonly parentId: string | null;
  readonly entryIds: readonly string[];
  readonly cutRecordId: string;
}

/** Proves the latest editable turn and rejects cuts that would split an already declared tool batch. */
export function prepareSessionReplacement(
  storage: SessionRuntimeStorage,
  manager: SessionManager,
  targetId: string,
): SessionReplacement {
  const sessionId = manager.getSessionId();
  const expectedLeaf = storage.latestEntryId(sessionId);
  const links = [...new NativeSessionQueries(storage).ancestors(sessionId, expectedLeaf)];
  const latest = links.find((link) => link.type === "message" && link.role === "user");
  if (latest?.id !== targetId)
    throw new ApiServiceError("INVALID_REQUEST", "仅能替换当前最后一条用户消息。");
  const target = storage.getEntry(sessionId, targetId);
  if (target?.type !== "message" || target.message.role !== "user")
    throw inconsistent("待替换用户消息缺失。");
  let parentId = target.parentId;
  let firstId = target.id;
  const parent = parentId ? storage.getEntry(sessionId, parentId) : null;
  if (parent?.type === "custom" && parent.customType === IMAGE_REQUEST_INTENT)
    throw new ApiServiceError("INVALID_REQUEST", "图片请求替换必须提供新的图片请求快照。");
  if (parent?.type === "custom" && parent.customType === ATTACHMENT_ENTRY_TYPE) {
    const children = storage.sql
      .statement(
        "SELECT entry_id FROM run_event WHERE session_id = ? AND parent_entry_id = ? LIMIT 2",
      )
      .all(sessionId, parent.id);
    if (children.length === 1) {
      firstId = parent.id;
      parentId = parent.parentId;
    }
  }
  const rows = storage.sql
    .statement(
      `WITH RECURSIVE tree(id, entry_id) AS (
    SELECT id, entry_id FROM run_event WHERE session_id = ? AND entry_id = ?
    UNION ALL SELECT body.id, body.entry_id FROM tree JOIN run_event body
      ON body.session_id = ? AND body.parent_entry_id = tree.entry_id AND body.id > tree.id
  ) SELECT id, entry_id FROM tree ORDER BY id`,
    )
    .all(sessionId, firstId, sessionId) as RuntimeRow[];
  const ids = rows.map((row) => rowText(row, "entry_id"));
  const first = rows[0];
  if (!first) throw inconsistent("替换边界缺失。");
  const selected = JSON.stringify(ids);
  const split = storage.sql.get(
    `SELECT invocation.id FROM tool_invocation invocation
    JOIN run_event origin ON origin.id = invocation.event_id
    WHERE invocation.session_id = ? AND origin.entry_id NOT IN (SELECT value FROM json_each(?))
      AND origin.id < ? AND EXISTS (
        SELECT 1 FROM run_event binding WHERE binding.tool_invocation_id = invocation.id
          AND binding.type = 'tool.result_committed'
          AND json_extract(binding.data_json, '$.entryId') IN (SELECT value FROM json_each(?))) LIMIT 1`,
    sessionId,
    selected,
    BigInt(String(first["id"])),
    selected,
  );
  if (split)
    throw new ApiServiceError(
      "INVALID_REQUEST",
      "该消息位于已有工具批次中，不能单独删除；请发送新消息。",
    );
  return {
    targetId,
    expectedLeaf,
    parentId,
    entryIds: ids,
    cutRecordId: String(first["id"]),
  };
}

/** Removes one proved turn and its control facts in the same transaction as the new accepted input. */
export function commitSessionReplacement(
  storage: SessionRuntimeStorage,
  transaction: RuntimeTransaction,
  sessionId: string,
  replacement: SessionReplacement,
): void {
  if (
    storage.latestEntryId(sessionId) !== replacement.expectedLeaf ||
    storage.getActiveRun(sessionId)
  )
    throw new ApiServiceError("SESSION_BUSY", "会话已变化，请重新编辑。");
  const client = storage.sql.database.client;
  if (!client.inTransaction) throw inconsistent("替换必须在输入接受事务内提交。");
  // 先释放任务组对待截断 Run 的关联，恢复只在本次输入接受事务内生效。
  storage.taskGroups.clear(sessionId);
  const ids = JSON.stringify(replacement.entryIds);
  const calls = client
    .prepare(
      `SELECT id FROM tool_invocation WHERE session_id = ? AND event_id IN (
    SELECT id FROM run_event WHERE session_id = ? AND entry_id IN (SELECT value FROM json_each(?)))`,
    )
    .all(sessionId, sessionId, ids) as { id: string }[];
  const callIds = JSON.stringify(calls.map((row) => row.id));
  const runs = client
    .prepare(
      `SELECT DISTINCT run_id FROM run_event WHERE session_id = ?
    AND entry_id IN (SELECT value FROM json_each(?)) AND run_id IS NOT NULL`,
    )
    .all(sessionId, ids) as { run_id: string }[];
  const completeRuns = runs.filter(
    (run) =>
      !client
        .prepare(
          `SELECT id FROM run_event WHERE session_id = ? AND run_id = ? AND entry_id IS NOT NULL
      AND entry_id NOT IN (SELECT value FROM json_each(?)) LIMIT 1`,
        )
        .get(sessionId, run.run_id, ids),
  );
  client
    .prepare(
      `DELETE FROM run_event WHERE session_id = ? AND (
    entry_id IN (SELECT value FROM json_each(?)) OR tool_invocation_id IN (SELECT value FROM json_each(?))
    OR (entry_id IS NULL AND run_id IN (SELECT value FROM json_each(?)) AND id >= ?))`,
    )
    .run(
      sessionId,
      ids,
      callIds,
      JSON.stringify(runs.map((row) => row.run_id)),
      BigInt(replacement.cutRecordId),
    );
  client
    .prepare(
      `DELETE FROM run_event WHERE session_id = ? AND run_id IN (SELECT value FROM json_each(?))`,
    )
    .run(sessionId, JSON.stringify(completeRuns.map((row) => row.run_id)));
  client
    .prepare(
      "DELETE FROM tool_invocation WHERE session_id = ? AND id IN (SELECT value FROM json_each(?))",
    )
    .run(sessionId, callIds);
  client
    .prepare(
      `DELETE FROM run WHERE session_id = ? AND id IN (SELECT value FROM json_each(?))
    AND NOT EXISTS (SELECT 1 FROM run_event WHERE run_event.session_id = run.session_id AND run_event.run_id = run.id)`,
    )
    .run(sessionId, JSON.stringify(runs.map((row) => row.run_id)));
  storage.taskGroups.rebuild(sessionId, replacement.parentId);
  transaction.emit(
    { sessionId, runId: null, toolInvocationId: null },
    {
      type: "session.history_replaced",
      data: {
        version: 1,
        targetEntryId: replacement.targetId,
        parentEntryId: replacement.parentId,
      },
    },
  );
}
