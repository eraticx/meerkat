import type { ToolInvocationSummary } from "@meerkat/protocol";

import { ApiServiceError } from "../../server/errors.js";
import {
  inconsistent,
  invocationColumns,
  invocationFromRow,
  rowInteger,
  type RuntimeSql,
} from "./runtime-sql.js";
import type { RuntimeTransaction } from "./runtime-transaction.js";

const subtree = `WITH RECURSIVE tree(id) AS (
  SELECT id FROM tool_invocation WHERE session_id = ? AND id = ?
  UNION ALL
  SELECT child.id FROM tool_invocation AS child JOIN tree ON child.parent_invocation_id = tree.id
  WHERE child.session_id = ?
)`;

/** Completes the exact root subtree once, retaining all child bodies and known outcomes. */
export function completeRuntimeCallTree(
  sql: RuntimeSql,
  transaction: RuntimeTransaction,
  sessionId: string,
  rootId: string,
): ToolInvocationSummary {
  const row = sql.get(
    `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND id = ?`,
    sessionId,
    rootId,
  );
  if (!row) throw new ApiServiceError("TOOL_INVOCATION_NOT_FOUND", "根调用不存在。");
  const root = invocationFromRow(row);
  if (root.parentInvocationId !== null || root.runId === null)
    throw new ApiServiceError("TOOL_CALL_CONFLICT", "只能结束当前 Run 的根调用树。");
  if (root.finishedAt !== null) return root;
  if (!["succeeded", "failed", "cancelled", "unknown"].includes(root.status))
    throw new ApiServiceError("TOOL_CALL_CONFLICT", "根调用尚无最终结果。");
  // Validate the entire scoped tree in SQL without allocating every descendant DTO in the Host.
  const checked = sql.get(
    `${subtree} SELECT
       max(invocation.run_id IS NOT ? OR invocation.event_id IS NOT ?) AS invalid_scope,
       max(invocation.id <> ? AND invocation.finished_at IS NULL) AS unfinished,
       max(NOT EXISTS (SELECT 1 FROM run_event AS event
         WHERE event.session_id = invocation.session_id AND event.tool_invocation_id = invocation.id
           AND event.type = 'tool.result_committed')) AS missing_result
     FROM tool_invocation AS invocation JOIN tree ON tree.id = invocation.id`,
    sessionId,
    rootId,
    sessionId,
    root.runId,
    rowInteger(row, "event_id"),
    rootId,
  );
  if (!checked) throw inconsistent("调用树校验结果缺失。");
  if (rowInteger(checked, "invalid_scope") !== 0n) throw inconsistent("调用树跨问答或消息关联。");
  if (rowInteger(checked, "unfinished") !== 0n)
    throw new ApiServiceError("TOOL_CALL_CONFLICT", "子调用尚未完成。");
  if (rowInteger(checked, "missing_result") !== 0n)
    throw inconsistent("调用树缺少已提交结果关联。");
  const now = Date.now();
  const updated = sql.records.finishInvocation(sessionId, rootId, root.status, now);
  if (!updated) throw inconsistent("调用树结束条件更新失败。");
  transaction.emit(
    { sessionId, runId: root.runId, toolInvocationId: rootId },
    {
      type: "tool.completed",
      data: { version: 1, messageId: root.messageId, toolCallId: root.toolCallId },
    },
  );
  return invocationFromRow({ ...updated, assistant_entry_id: root.messageId });
}
