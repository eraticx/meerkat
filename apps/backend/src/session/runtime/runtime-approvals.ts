import { randomUUID } from "node:crypto";
import { toolApprovalSchema, type ToolApproval, type ToolApprovalStatus } from "@meerkat/protocol";

import { ApiServiceError } from "../../server/errors.js";
import {
  inconsistent,
  invocationColumns,
  invocationFromRow,
  rowNullableText,
  rowNullableTime,
  rowText,
  rowTime,
  type RuntimeSql,
  type RuntimeRow,
} from "./runtime-sql.js";
import type { RuntimeTransaction } from "./runtime-transaction.js";
import { assertApprovalState } from "./runtime-records.js";

/** Durable human decisions; the Host separately owns permission to resume its live waiting call. */
export class RuntimeApprovals {
  public constructor(private readonly sql: RuntimeSql) {}

  /** The invocation join enforces Session ownership without duplicating a Session column. */
  public get(sessionId: string, id: string): ToolApproval | null {
    const row = this.sql.get(
      "SELECT approval.*, invocation.tool_name FROM tool_approval AS approval JOIN tool_invocation AS invocation ON invocation.id = approval.tool_invocation_id WHERE invocation.session_id = ? AND approval.id = ?",
      sessionId,
      id,
    );
    return row ? approvalFromRow(row) : null;
  }

  /** Called after fixed input confirmation; no transaction is held while awaiting the user. */
  public request(
    transaction: RuntimeTransaction,
    sessionId: string,
    invocationId: string,
    expiresAt: Date | null = null,
  ): ToolApproval {
    this.requireTransaction();
    const row = this.sql.get(
      `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND id = ?`,
      sessionId,
      invocationId,
    );
    if (!row) throw new ApiServiceError("TOOL_INVOCATION_NOT_FOUND", "工具调用不存在。");
    const invocation = invocationFromRow(row);
    if (!invocation.runId || invocation.status !== "pending" || invocation.startedAt !== null)
      throw new ApiServiceError("TOOL_APPROVAL_CONFLICT", "调用无法发起审批。");
    const id = randomUUID();
    const now = Date.now();
    if (expiresAt && expiresAt.getTime() <= now)
      throw new ApiServiceError("TOOL_APPROVAL_CONFLICT", "审批期限已失效。");
    this.sql.records.createApproval(id, invocationId, now, expiresAt?.getTime() ?? null);
    transaction.transitionInvocation(sessionId, invocationId, "pending", "waiting_approval");
    const approval = this.get(sessionId, id);
    if (!approval) throw inconsistent("审批创建后不可读取。");
    transaction.emit(
      { sessionId, runId: invocation.runId, toolInvocationId: invocationId },
      {
        type: "approval.requested",
        data: { version: 1, approval },
      },
    );
    return approval;
  }

  /**
   * Resolves one live request or returns an identical earlier decision without resuming execution.
   * @param resultCode Describes how the approval ended; null for an ordinary human decision.
   * @throws On a conflicting terminal decision; the caller must validate the live Host before first use.
   */
  public resolve(
    transaction: RuntimeTransaction,
    sessionId: string,
    id: string,
    status: Exclude<ToolApprovalStatus, "pending">,
    resultCode: string | null = null,
  ): ToolApproval {
    this.requireTransaction();
    const before = this.get(sessionId, id);
    if (!before) throw new ApiServiceError("TOOL_APPROVAL_NOT_FOUND", "审批不存在。");
    if (before.status === status) return before;
    if (before.status !== "pending")
      throw new ApiServiceError("TOOL_APPROVAL_CONFLICT", "审批已经结束或决定冲突。");
    const invocationRow = this.sql.get(
      `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND id = ?`,
      sessionId,
      before.toolInvocationId,
    );
    if (!invocationRow) throw inconsistent("审批关联调用缺失。");
    const invocation = invocationFromRow(invocationRow);
    if (!invocation.runId || invocation.status !== "waiting_approval")
      throw new ApiServiceError("TOOL_APPROVAL_CONFLICT", "调用不再等待该审批。");
    if (status === "approved" && before.expiresAt && Date.parse(before.expiresAt) <= Date.now())
      throw new ApiServiceError("TOOL_APPROVAL_CONFLICT", "审批已过期。");
    const changed = this.sql.records.resolveApproval(id, status, Date.now(), resultCode);
    if (changed !== 1) throw inconsistent("审批条件更新失败。");
    const approval = this.get(sessionId, id);
    if (!approval) throw inconsistent("审批决定不可读取。");
    transaction.emit(
      { sessionId, runId: invocation.runId, toolInvocationId: invocation.id },
      {
        type: "approval.resolved",
        data: { version: 1, approval },
      },
    );
    return approval;
  }

  private requireTransaction(): void {
    if (!this.sql.database.client.inTransaction) throw inconsistent("审批必须在调用写事务内变更。");
  }
}

/** Projects an already scoped approval row; list joins supply tool_name without per-item queries. */
export function approvalFromRow(row: RuntimeRow): ToolApproval {
  const approval = toolApprovalSchema.parse({
    id: rowText(row, "id"),
    toolInvocationId: rowText(row, "tool_invocation_id"),
    status: rowText(row, "status"),
    requestedAt: rowTime(row, "requested_at"),
    expiresAt: rowNullableTime(row, "expires_at"),
    resolvedAt: rowNullableTime(row, "resolved_at"),
    resultCode: rowNullableText(row, "result_code"),
    summary: `执行 ${rowText(row, "tool_name")}`,
  });
  assertApprovalState(approval.status, approval.resolvedAt);
  return approval;
}
