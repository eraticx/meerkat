import { fingerprintToolInput, type Tool } from "@meerkat/tool-execution";
import type { ToolApproval, ToolInvocationStatus } from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import type { RuntimeCommit, SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import type { RuntimeTransaction } from "../runtime/runtime-transaction.js";
import { inconsistent } from "../runtime/runtime-sql.js";

/** Process-local authority associated with a fixed tool input; never restored from approved rows. */
export interface ApprovalCall {
  readonly id: string;
  readonly toolName: string;
  prepared?: { tool: Tool; schema: string; context: string };
  approval?: ToolApproval;
  revoked?: boolean;
  finalStatus?: ToolInvocationStatus;
}

interface ApprovalControlOptions {
  sessionId: string;
  storage: SessionRuntimeStorage;
  write: <T>(action: (transaction: RuntimeTransaction) => T) => RuntimeCommit<T>;
  guard: <T>(action: () => T) => T;
}

/** Saves human decisions and revokes live permits without changing earlier decisions or tool results. */
export class ToolApprovalControl {
  public constructor(private readonly options: ApprovalControlOptions) {}

  /** Saves a pending request before exposing a dialog; revoked calls cannot request approval again. */
  public request(call: ApprovalCall): ToolApproval {
    if (call.revoked) throw new Error("工具调用上下文已失效。");
    return this.options.guard(() => {
      const approval = this.options.write((transaction) =>
        this.options.storage.approvals.request(transaction, this.options.sessionId, call.id),
      ).value;
      call.approval = approval;
      return approval;
    });
  }

  /** Resolves a live wait; a prior revocation returns its saved fact and cannot grant a new permit. */
  public resolve(
    call: ApprovalCall,
    approved: boolean,
    tool: Tool | null,
    context: string,
    cancelled: boolean,
  ): ToolApproval {
    const pending = call.approval;
    if (!pending) throw inconsistent("调用没有当前待决审批。");
    if (pending.status !== "pending") {
      if (call.revoked || cancelled || pending.status === (approved ? "approved" : "rejected"))
        return pending;
      throw new ApiServiceError("TOOL_APPROVAL_CONFLICT", "审批已经结束或决定冲突。");
    }
    const valid = !call.revoked && !!tool && matchesPreparedTool(call, tool, context);
    return this.options.guard(() => {
      const approval = this.options.write((transaction) =>
        this.options.storage.approvals.resolve(
          transaction,
          this.options.sessionId,
          pending.id,
          cancelled || !valid ? "cancelled" : approved ? "approved" : "rejected",
          cancelled ? "RUN_CANCELLED" : !valid ? "CONTEXT_CHANGED" : null,
        ),
      ).value;
      call.approval = approval;
      if (!valid || cancelled) {
        call.revoked = true;
        call.finalStatus = "cancelled";
      }
      return approval;
    });
  }

  /**
   * Revokes undispatched calls; terminal tool state still requires Pi's committed error result.
   * @param resultCode Describes the revocation saved with each pending approval.
   * @returns IDs of approvals cancelled by this revocation.
   */
  public invalidate(
    calls: Iterable<ApprovalCall>,
    resultCode: string,
    toolName?: string,
  ): string[] {
    return this.options.guard(() => {
      const affected = [...calls].filter((call) => {
        if (call.revoked || (toolName !== undefined && call.toolName !== toolName)) return false;
        const stored = this.options.storage.getInvocation(this.options.sessionId, call.id);
        return stored?.startedAt === null && stored.finishedAt === null;
      });
      if (!affected.length) return [];
      const resolved = this.options.write((transaction) =>
        affected.flatMap((call) =>
          call.approval?.status === "pending"
            ? [
                this.options.storage.approvals.resolve(
                  transaction,
                  this.options.sessionId,
                  call.approval.id,
                  "cancelled",
                  resultCode,
                ),
              ]
            : [],
        ),
      ).value;
      const decisions = new Map(resolved.map((approval) => [approval.toolInvocationId, approval]));
      for (const call of affected) {
        call.revoked = true;
        call.finalStatus = "cancelled";
        const decision = decisions.get(call.id);
        if (decision) call.approval = decision;
      }
      return resolved.map(({ id }) => id);
    });
  }
}

/** 比较执行器、原始 JSON Schema 与权限上下文；包装参数中的运行时元数据不参与指纹。 */
export function matchesPreparedTool(call: ApprovalCall, tool: Tool, context: string): boolean {
  return (
    call.prepared?.tool === tool &&
    call.prepared.context === context &&
    call.prepared.schema === fingerprintToolInput(tool.inputSchema)
  );
}
