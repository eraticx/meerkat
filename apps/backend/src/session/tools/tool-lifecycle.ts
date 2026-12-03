import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  TOOL_INPUT_ENTRY_TYPE,
  TOOL_RESULT_ENTRY_TYPE,
  piJsonValueSchema,
  type ToolApproval,
  type ToolInvocationSummary,
} from "@meerkat/protocol";
import {
  fingerprintToolInput,
  type Tool,
  type ToolInvocation,
  type ToolResultMaterial,
} from "@meerkat/tool-execution";
import type { SessionRuntimeStorage, RuntimeCommit } from "../runtime/runtime-storage.js";
import type { RuntimeTransaction } from "../runtime/runtime-transaction.js";
import { inconsistent } from "../runtime/runtime-sql.js";
import { readToolRecoveryRecords } from "./tool-recovery-query.js";
import { recoverToolResult } from "./tool-recovery-result.js";
import { locateToolRecoveryBranch } from "./tool-recovery-branch.js";
import { batchSessionAppends } from "../history/append-observer.js";
import {
  ToolApprovalControl,
  matchesPreparedTool,
  type ApprovalCall,
} from "./tool-approval-control.js";

interface LiveCall extends ApprovalCall {
  readonly id: string;
  readonly runId: string;
  readonly messageId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly parentInvocationId: string | null;
  input: unknown;
}
interface StagedBody {
  call: LiveCall;
  kind: "child" | "input" | "result";
  result?: ToolResultMaterial;
}
interface ToolLifecycleOptions {
  manager: () => SessionManager;
  storage: SessionRuntimeStorage;
  /** Verifies the current asynchronous operation and returns its accepted Run ID. */
  runId: () => string;
  write: <T>(action: (transaction: RuntimeTransaction) => T) => RuntimeCommit<T>;
  waitForChild: <T>(id: string, action: () => Promise<T>) => Promise<T>;
  guard: <T>(action: () => T) => T;
}

/** Commits declared calls, fixed inputs and final results at the native Pi append boundaries. */
export class SessionToolLifecycle {
  /** Host 可装配同步状态提交边界；未装配时直接保存子结果。 */
  public resultBoundary?: (
    toolCallId: string,
    result: ToolResultMaterial,
    append: (result: ToolResultMaterial) => void,
  ) => void;
  private readonly calls = new Map<string, LiveCall>();
  private readonly staged: StagedBody[] = [];
  private readonly approvals: ToolApprovalControl;
  private recoveryReason: string | null = null;

  public constructor(private readonly options: ToolLifecycleOptions) {
    this.approvals = new ToolApprovalControl({ ...options, sessionId: this.sessionId });
  }

  /** Drops completed execution identities before a new exclusive replacement starts. */
  public reset(): void {
    if (
      this.staged.length ||
      [...this.calls.values()].some(
        (call) => this.options.storage.getInvocation(this.sessionId, call.id)?.finishedAt === null,
      )
    )
      throw inconsistent("工具调用或正文尚未结束，不能重置。");
    this.calls.clear();
  }

  /** Called inside the same transaction that stores the immutable native body. */
  public capture(transaction: RuntimeTransaction, runId: string, entry: SessionEntry): void {
    if (entry.type === "message" && entry.message.role === "assistant") {
      if (["error", "aborted"].includes(entry.message.stopReason)) return;
      for (const call of this.calls.values()) {
        const previous = this.options.storage.getInvocation(this.sessionId, call.id);
        if (previous?.finishedAt === null)
          throw inconsistent("上一批工具调用尚未收口，不能接受新的 Assistant 调用。");
      }
      this.calls.clear();
      for (const block of entry.message.content) {
        if (block.type !== "toolCall") continue;
        if (this.calls.has(block.id)) throw inconsistent("Assistant 的工具调用 ID 重复。");
        const call: LiveCall = {
          id: randomUUID(),
          runId,
          messageId: entry.id,
          toolCallId: block.id,
          toolName: block.name,
          parentInvocationId: null,
          input: structuredClone(block.arguments),
        };
        transaction.registerInvocation({ sessionId: this.sessionId, ...call, entryId: entry.id });
        this.calls.set(block.id, call);
      }
      return;
    }
    if (entry.type === "message" && entry.message.role === "toolResult") {
      const call = this.calls.get(entry.message.toolCallId);
      // Historical recovery and failed partial Assistant messages have no new execution permit.
      if (!call) return;
      if (call.parentInvocationId || call.toolName !== entry.message.toolName)
        throw inconsistent("原生 ToolResult 与当前根调用不匹配。");
      this.commitResult(transaction, call, entry.id, entry.message.isError);
      transaction.completeCallTree(this.sessionId, call.id);
      return;
    }
    if (entry.type !== "custom") return;
    const data = entry.data as { invocationId?: unknown } | undefined;
    const index = this.staged.findIndex(
      (body) =>
        body.call.id === data?.invocationId &&
        entry.customType ===
          (body.kind === "result" ? TOOL_RESULT_ENTRY_TYPE : TOOL_INPUT_ENTRY_TYPE),
    );
    const body = this.staged[index];
    if (!body) return;
    const { call, kind, result } = body;
    if (call.runId !== runId) throw inconsistent("工具正文不能跨 Run 提交。");
    if (kind === "child" && entry.customType === TOOL_INPUT_ENTRY_TYPE) {
      transaction.registerInvocation({ sessionId: this.sessionId, ...call, entryId: entry.id });
    } else if (kind === "input" && entry.customType === TOOL_INPUT_ENTRY_TYPE) {
      transaction.emit(this.scope(call), {
        type: "tool.input_committed",
        data: this.binding(call, entry.id),
      });
    } else if (kind === "result" && result && entry.customType === TOOL_RESULT_ENTRY_TYPE) {
      this.commitResult(transaction, call, entry.id, result.isError);
    } else throw inconsistent("工具正文类型与当前提交边界不匹配。");
    this.staged.splice(index, 1);
  }

  /** Registers a real nested call before Pi prepares or validates its arguments. */
  public declareChild(
    toolCallId: string,
    toolName: string,
    parentToolCallId: string,
    input: unknown,
  ): void {
    this.options.guard(() => {
      const parent = this.requireCall(parentToolCallId);
      if (this.calls.has(toolCallId)) throw inconsistent("子调用身份重复。");
      const call: LiveCall = {
        id: randomUUID(),
        runId: parent.runId,
        messageId: parent.messageId,
        toolCallId,
        toolName,
        parentInvocationId: parent.id,
        input: structuredClone(input),
      };
      this.appendBody({ call, kind: "child" }, () =>
        this.options.manager().appendCustomEntry(TOOL_INPUT_ENTRY_TYPE, {
          ...this.identity(call),
          input: piJsonValueSchema.parse(input),
        }),
      );
      this.calls.set(toolCallId, call);
    });
  }

  /** 审批前冻结实际参数与工具注册；指纹使用原始 JSON Schema，排除 Pi 参数包装的运行时函数。 */
  public prepare(
    toolCallId: string,
    toolName: string,
    input: unknown,
    tool: Tool | null,
    context: string,
  ): void {
    if (this.requireCall(toolCallId).revoked) throw new Error("工具调用上下文已失效。");
    this.options.guard(() => {
      const call = this.requireCall(toolCallId);
      if (call.toolName !== toolName || call.prepared) throw inconsistent("调用准备身份冲突。");
      const actual = piJsonValueSchema.parse(structuredClone(input));
      if (!isDeepStrictEqual(call.input, actual)) {
        this.appendBody({ call, kind: "input" }, () =>
          this.options.manager().appendCustomEntry(TOOL_INPUT_ENTRY_TYPE, {
            ...this.identity(call),
            input: actual,
          }),
        );
        call.input = actual;
      }
      if (tool) call.prepared = { tool, schema: fingerprintToolInput(tool.inputSchema), context };
    });
  }

  /** Commits running immediately before the real executor; a saved approval alone cannot dispatch. */
  public beforeExecute(invocation: ToolInvocation, tool: Tool, context: string): void {
    if (this.requireCall(invocation.toolCallId).revoked) throw new Error("工具调用上下文已失效。");
    const run = this.options.storage.getRun(this.sessionId, this.options.runId());
    if (invocation.abortSignal?.aborted || run?.status === "cancelling")
      throw new Error("工具执行已取消。");
    this.options.guard(() => {
      const call = this.requireCall(invocation.toolCallId);
      this.assertPrepared(call, tool, context);
      if (invocation.abortSignal?.aborted || !isDeepStrictEqual(invocation.input, call.input))
        throw inconsistent("工具已停止或实际输入发生变化。");
      const stored = this.requireStored(call);
      if (stored.status !== "pending" && stored.status !== "waiting_approval")
        throw inconsistent("调用不再处于可分发状态。");
      if (stored.status === "waiting_approval" && call.approval?.status !== "approved")
        throw inconsistent("调用没有当前 Host 的人工批准。");
      this.options.write((transaction) => {
        const current = this.options.storage.getRun(this.sessionId, call.runId);
        if (current?.status === "waiting_approval" || current?.status === "waiting_input")
          transaction.transitionRun(this.sessionId, call.runId, current.status, "running");
        transaction.transitionInvocation(this.sessionId, call.id, stored.status, "running");
      });
    });
  }

  /** Persists an approval before displaying it; the live call remains the execution authority. */
  public requestApproval(toolCallId: string): ToolApproval {
    return this.approvals.request(this.requireCall(toolCallId));
  }

  /** Resolves only this operation's still-live request after checking its immutable context. */
  public resolveApproval(
    toolCallId: string,
    approved: boolean,
    tool: Tool | null,
    context: string,
    cancelled = false,
  ): ToolApproval {
    return this.approvals.resolve(this.requireCall(toolCallId), approved, tool, context, cancelled);
  }

  /**
   * Cancels current waits and invalidates undispatched permits after a configuration/tool change.
   * @param resultCode Describes the revocation saved with each pending approval.
   * @returns IDs of approvals cancelled by this revocation.
   */
  public invalidateApprovals(resultCode: string, toolName?: string): string[] {
    return this.approvals.invalidate(this.calls.values(), resultCode, toolName);
  }

  /** Appends a normalized child result; the supplied append also captures its attachment manifest. */
  public finishChild(
    toolCallId: string,
    result: ToolResultMaterial,
    append: (data: object, result: ToolResultMaterial) => void,
  ): void {
    this.options.guard(() => {
      const call = this.requireCall(toolCallId);
      if (!call.parentInvocationId) throw inconsistent("子结果缺少父调用。");
      const identity = this.identity(call);
      const finish = (final: ToolResultMaterial) =>
        this.appendBody({ call, kind: "result", result: final }, () => append(identity, final));
      if (this.resultBoundary) this.resultBoundary(toolCallId, result, finish);
      else finish(result);
    });
  }

  /** Persists a local question independently from approval before its first UI frame. */
  public questionStarted(toolCallId: string, requestId: string): void {
    this.options.guard(() => {
      const call = this.requireCall(toolCallId);
      this.options.write((transaction) => {
        transaction.transitionInvocation(this.sessionId, call.id, "running", "waiting_input");
        transaction.emit(this.scope(call), {
          type: "question.requested",
          data: { version: 1, requestId },
        });
      });
    });
  }

  /** Records the local answer/cancellation before acknowledging it; no question Promise is recoverable. */
  public questionFinished(toolCallId: string, requestId: string, cancelled: boolean): void {
    this.options.guard(() => {
      const call = this.requireCall(toolCallId);
      this.options.write((transaction) => {
        transaction.emit(this.scope(call), {
          type: cancelled ? "question.cancelled" : "question.resolved",
          data: { version: 1, requestId },
        });
        transaction.transitionInvocation(this.sessionId, call.id, "waiting_input", "running");
      });
      if (cancelled) call.finalStatus = "cancelled";
    });
  }

  /** Returns the internal attachment-owner ID and exact Assistant origin without querying historical calls. */
  public origin(toolCallId: string) {
    const { id, messageId } = this.requireCall(toolCallId);
    return { id, messageId };
  }

  /** Known sequential orchestrators declare their own suspension; an opaque script remains runnable. */
  public waitForChild<T>(toolCallId: string, action: () => Promise<T>): Promise<T> {
    return this.options.waitForChild(this.requireCall(toolCallId).id, action);
  }

  /** Returns the current operation's exact stored call, including its parent; never searches history. */
  public describe(toolCallId: string): ToolInvocationSummary {
    return this.requireStored(this.requireCall(toolCallId));
  }

  /** 校验子调用已持久完成且父身份、工具名一致；不匹配时封锁 Host。 */
  public assertChildCompleted(
    toolCallId: string,
    parentToolCallId: string,
    toolName: string,
  ): void {
    const call = this.describe(toolCallId);
    if (call.parentInvocationId !== this.describe(parentToolCallId).id || call.finishedAt === null)
      throw inconsistent("子调用结束前尚未保存有效结果。");
    if (call.toolName !== toolName) throw inconsistent("子调用结束的工具名不一致。");
  }

  /** Preserves a tool's explicit unknown/cancelled outcome until its normalized body commits. */
  public setFinalStatus(toolCallId: string, status: "unknown" | "cancelled" | "failed"): void {
    const call = this.requireCall(toolCallId);
    if (this.requireStored(call).startedAt === null)
      throw inconsistent("未分发调用不能设置执行结果。");
    call.finalStatus = status;
  }

  /** Fences the Host even when Pi converts a persistence-hook exception into an ordinary tool error. */
  public fail(error: unknown): never {
    return this.options.guard(() => {
      throw error;
    });
  }

  /**
   * 为指定 Run 还原未完成根调用及其全部后代，不恢复输入或执行许可。
   * @param runId - 当前需要恢复的 Run；身份冲突或等待审批缺少持久事实时抛出一致性错误。
   */
  public restore(runId: string): void {
    this.calls.clear();
    for (const { invocation: stored, approvalId } of readToolRecoveryRecords(
      this.options.storage.sql,
      this.sessionId,
      runId,
    )) {
      if (this.calls.has(stored.toolCallId)) throw inconsistent("未完成调用存在跨消息身份冲突。");
      const call: LiveCall = { ...stored, runId, input: null };
      if (approvalId !== null) {
        const saved = this.options.storage.approvals.get(this.sessionId, approvalId);
        if (saved) call.approval = saved;
      }
      if (stored.status === "waiting_approval" && !call.approval)
        throw inconsistent("等待审批的调用缺少持久审批事实。");
      this.calls.set(call.toolCallId, call);
    }
  }

  /**
   * Closes calls after executors exit, using a proven native batch branch without replay.
   * 恢复只允许当前路径；原生结果与失败 Assistant 同事务提交，提交尾部成为当前位置。
   */
  public recover(
    appendChild: (identity: object, result: ToolResultMaterial) => void,
    reason = "EXECUTION_STOPPED",
  ): void {
    this.options.guard(() => {
      const calls = [...this.calls.values()];
      const roots = calls.filter((call) => call.parentInvocationId === null);
      const missing = roots.filter((call) => {
        if (this.options.storage.binding(this.sessionId, call.id, "tool.result_committed"))
          return false;
        if (
          ["succeeded", "failed", "cancelled", "unknown"].includes(this.requireStored(call).status)
        )
          throw inconsistent("已终结根调用缺少结果关联。");
        return true;
      });
      const branch = missing.length
        ? locateToolRecoveryBranch(this.options.storage, this.options.manager(), missing)
        : null;
      if (branch && !branch.selected) throw inconsistent("未完成调用不属于当前会话路径。");
      this.recoveryReason = reason;
      try {
        if (branch) this.options.manager().branch(branch.tailId);
        for (const call of calls.filter((item) => item.parentInvocationId).reverse()) {
          const stored = this.requireStored(call);
          if (stored.finishedAt !== null) continue;
          if (["succeeded", "failed", "cancelled", "unknown"].includes(stored.status))
            throw inconsistent("已终结子调用缺少完成事实。");
          const result = this.recoveryResult(call, stored);
          this.finishChild(call.toolCallId, result, (identity, final) =>
            appendChild(identity, final),
          );
        }
        const remaining = new Set(missing.map(({ id }) => id));
        for (const call of roots) {
          if (remaining.has(call.id)) continue;
          this.options.write((transaction) =>
            transaction.completeCallTree(this.sessionId, call.id),
          );
        }
        const results = missing.map((call) => {
          const stored = this.requireStored(call);
          if (["succeeded", "failed", "cancelled", "unknown"].includes(stored.status))
            throw inconsistent("已终结根调用缺少结果关联。");
          return { call, material: this.recoveryResult(call, stored) };
        });
        if (results.length)
          batchSessionAppends(this.options.manager(), () => {
            if (branch?.failure) {
              if (branch.failure.parentId) this.options.manager().branch(branch.failure.parentId);
              else this.options.manager().resetLeaf();
            }
            for (const { call, material } of results)
              this.options.manager().appendMessage({
                role: "toolResult",
                toolCallId: call.toolCallId,
                toolName: call.toolName,
                content: material.content,
                ...(material.details === undefined
                  ? {}
                  : { details: piJsonValueSchema.parse(material.details) }),
                isError: material.isError,
                timestamp: Date.now(),
              });
            if (branch?.failure?.message.role === "assistant")
              this.options.manager().appendMessage(branch.failure.message);
          });
      } finally {
        this.recoveryReason = null;
      }
    });
  }

  private recoveryResult(call: LiveCall, stored: ToolInvocationSummary): ToolResultMaterial {
    const recovered = recoverToolResult(this.options.storage, stored);
    call.finalStatus = recovered.status;
    return recovered.material;
  }

  private commitResult(
    transaction: RuntimeTransaction,
    call: LiveCall,
    entryId: string,
    isError: boolean,
  ): void {
    const stored = this.requireStored(call);
    const result = call.finalStatus ?? (isError ? "failed" : "succeeded");
    if (!["pending", "waiting_approval", "running", "waiting_input"].includes(stored.status))
      throw inconsistent("调用已经提交最终结果。");
    transaction.emit(this.scope(call), {
      type: "tool.result_committed",
      data: this.binding(call, entryId),
    });
    if (call.approval?.status === "pending") {
      call.approval = this.options.storage.approvals.resolve(
        transaction,
        this.sessionId,
        call.approval.id,
        "cancelled",
        this.recoveryReason ?? "EXECUTION_STOPPED",
      );
    }
    if (stored.status === "waiting_input") {
      const latest = this.options.storage.sql.get(
        "SELECT type, data_json FROM run_event WHERE session_id = ? AND tool_invocation_id = ? AND type IN ('question.requested', 'question.resolved', 'question.cancelled') ORDER BY id DESC LIMIT 1",
        this.sessionId,
        call.id,
      );
      if (latest?.["type"] === "question.requested" && typeof latest["data_json"] === "string") {
        const data: unknown = JSON.parse(latest["data_json"]);
        if (
          !data ||
          typeof data !== "object" ||
          !("requestId" in data) ||
          typeof data.requestId !== "string"
        )
          throw inconsistent("本地交互缺少合法请求身份。");
        transaction.emit(this.scope(call), {
          type: "question.cancelled",
          data: {
            version: 1,
            requestId: data.requestId,
            reasonCode: this.recoveryReason ?? "EXECUTION_STOPPED",
          },
        });
      }
    }
    const cancelled =
      stored.startedAt === null &&
      stored.status !== "running" &&
      this.options.storage.getRun(this.sessionId, call.runId)?.status === "cancelling";
    transaction.transitionInvocation(
      this.sessionId,
      call.id,
      stored.status,
      cancelled ? "cancelled" : result,
    );
  }

  private requireCall(toolCallId: string): LiveCall {
    const runId = this.options.runId();
    const call = this.calls.get(toolCallId);
    if (!call || call.runId !== runId) throw inconsistent("工具不属于当前已接受 Run。");
    return call;
  }
  private requireStored(call: LiveCall): ToolInvocationSummary {
    const stored = this.options.storage.getInvocation(this.sessionId, call.id);
    if (!stored) throw inconsistent("工具意图尚未持久化。");
    return stored;
  }
  private assertPrepared(call: LiveCall, tool: Tool, context: string): void {
    const run = this.options.storage.getRun(this.sessionId, call.runId);
    if (
      !run ||
      !["running", "waiting_approval", "waiting_input"].includes(run.status) ||
      !matchesPreparedTool(call, tool, context)
    )
      throw inconsistent("工具定义、权限上下文或 Run 分发资格已失效。");
  }
  private appendBody<T>(body: StagedBody, append: () => T): T {
    if (
      this.staged.some((pending) => pending.call.id === body.call.id && pending.kind === body.kind)
    )
      throw inconsistent("工具正文提交不能重复排队。");
    this.staged.push(body);
    try {
      return append();
    } catch (error) {
      const index = this.staged.indexOf(body);
      if (index >= 0) this.staged.splice(index, 1);
      throw error;
    }
  }
  private identity(call: LiveCall) {
    return {
      version: 1,
      sessionId: this.sessionId,
      runId: call.runId,
      invocationId: call.id,
      messageId: call.messageId,
      toolCallId: call.toolCallId,
    };
  }
  private binding(call: LiveCall, entryId: string) {
    return { version: 1 as const, messageId: call.messageId, toolCallId: call.toolCallId, entryId };
  }
  private scope(call: LiveCall) {
    return { sessionId: this.sessionId, runId: call.runId, toolInvocationId: call.id };
  }
  private get sessionId(): string {
    return this.options.manager().getSessionId();
  }
}
