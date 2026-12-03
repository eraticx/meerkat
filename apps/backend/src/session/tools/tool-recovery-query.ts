import type { ToolInvocationSummary } from "@meerkat/protocol";

import {
  inconsistent,
  invocationColumns,
  invocationFromRow,
  type RuntimeRow,
  type RuntimeSql,
} from "../runtime/runtime-sql.js";

/** 恢复查询的持久事实，不携带当前进程的工具实例、输入或执行许可。 */
export interface ToolRecoveryRecord {
  readonly invocation: ToolInvocationSummary;
  readonly approvalId: string | null;
}

/**
 * 读取指定 Run 未完成的根调用及其全部后代，保留已完成子调用和原有声明顺序。
 * @param sql - 运行时只读查询入口；不创建事务、不写入记录。
 * @param sessionId - 恢复记录所属会话。
 * @param runId - 当前需要恢复的 Run。
 * @returns 按声明顺序逐条转换的记录，使生命周期校验与状态还原仍按原顺序交错执行。
 * @throws 声明关联缺失或调用记录无效时抛出存储一致性或协议校验错误。
 */
export function* readToolRecoveryRecords(
  sql: RuntimeSql,
  sessionId: string,
  runId: string,
): Generator<ToolRecoveryRecord> {
  const rows = sql
    .statement(
      `WITH RECURSIVE tree AS (
      SELECT * FROM tool_invocation WHERE session_id = ? AND run_id = ?
        AND finished_at IS NULL AND parent_invocation_id IS NULL
      UNION ALL SELECT child.* FROM tool_invocation child JOIN tree ON child.parent_invocation_id = tree.id
        WHERE child.session_id = ? AND child.run_id = ?
    ) SELECT ${invocationColumns("tree")}, event.seq AS declaration_seq, approval.id AS approval_id FROM tree LEFT JOIN run_event event
      ON event.session_id = tree.session_id AND event.tool_invocation_id = tree.id
      AND event.type = 'tool.created'
      LEFT JOIN tool_approval approval ON approval.tool_invocation_id = tree.id ORDER BY event.seq`,
    )
    .all(sessionId, runId, sessionId, runId) as RuntimeRow[];
  for (const row of rows) {
    if (row["declaration_seq"] === null) throw inconsistent("未完成调用缺少声明输入关联。");
    yield {
      invocation: invocationFromRow(row),
      approvalId: typeof row["approval_id"] === "string" ? row["approval_id"] : null,
    };
  }
}
