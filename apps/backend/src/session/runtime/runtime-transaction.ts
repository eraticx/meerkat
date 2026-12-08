import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  piSessionEntrySchema,
  type RunStatus,
  type RunSummary,
  type RuntimeEventPayload,
  type SessionRuntimeEvent,
  type ToolInvocationStatus,
  type ToolInvocationSummary,
} from "@meerkat/protocol";

import { ApiServiceError } from "../../server/errors.js";
import { piEntryRecordMetadata, type PiEntryRecordType } from "../../storage/run-event-type.js";
import { serializeRuntimeData, type RuntimeJson } from "./runtime-records.js";
import { validateToolBody, type ToolBodyBinding } from "./runtime-call-body.js";
import { completeRuntimeCallTree } from "./runtime-call-tree.js";
import {
  RuntimeEventWriter,
  prepareRuntimeEvent,
  type PreparedRuntimeEvent,
} from "./runtime-event-writer.js";
import type { RuntimeScope } from "./runtime-storage.js";
import {
  inconsistent,
  invocationColumns,
  invocationFromRow,
  rowInteger,
  rowText,
  runFromRow,
  type RuntimeSql,
} from "./runtime-sql.js";

const terminalRuns = new Set<RunStatus>(["completed", "failed", "cancelled", "interrupted"]);
const terminalCalls = new Set<ToolInvocationStatus>([
  "succeeded",
  "failed",
  "cancelled",
  "unknown",
]);
const runTransitions: Record<RunStatus, readonly RunStatus[]> = {
  pending: ["running", "failed", "cancelling", "interrupted"],
  running: [
    "waiting_approval",
    "waiting_input",
    "completed",
    "failed",
    "cancelling",
    "interrupted",
  ],
  waiting_approval: ["running", "waiting_input", "failed", "cancelling", "interrupted"],
  waiting_input: ["running", "waiting_approval", "failed", "cancelling", "interrupted"],
  cancelling: ["cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
  interrupted: [],
};
const callTransitions: Record<ToolInvocationStatus, readonly ToolInvocationStatus[]> = {
  pending: ["waiting_approval", "running", "failed", "cancelled"],
  waiting_approval: ["running", "failed", "cancelled"],
  running: ["waiting_input", "succeeded", "failed", "cancelled", "unknown"],
  waiting_input: ["running", "succeeded", "failed", "cancelled"],
  succeeded: [],
  failed: [],
  cancelled: [],
  unknown: [],
};

/** A frozen, serialized append prepared outside the SQLite transaction. */
export interface CapturedPiEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: SessionEntry["type"];
  /** 数据库分类与原生 JSON 从同一份已校验快照产生。 */
  readonly recordType: PiEntryRecordType;
  /** 计划或图片请求的业务身份；从同一快照提取，无单一对象时为空。 */
  readonly dataId: string | null;
  readonly json: RuntimeJson;
}

/** Captures only a new Entry; it never clones the complete Session or stores provider transport data. */
export function capturePiEntry(entry: SessionEntry): CapturedPiEntry {
  const snapshot = structuredClone(entry);
  const parsed = piSessionEntrySchema.safeParse(snapshot);
  if (!parsed.success) throw parsed.error;
  const metadata = piEntryRecordMetadata(parsed.data);
  return Object.freeze({
    id: snapshot.id,
    parentId: snapshot.parentId,
    type: snapshot.type,
    recordType: metadata.type,
    dataId: metadata.dataId,
    json: serializeRuntimeData(snapshot),
  });
}

/** A synchronous write unit, constructed only by SessionRuntimeStorage.write(). */
export class RuntimeTransaction {
  private readonly eventWriter: RuntimeEventWriter;
  private readonly createdRuns = new Map<string, { sessionId: string; runId: string }>();
  private readonly touchedRuns = new Map<string, { sessionId: string; runId: string }>();
  private readonly touchedCalls = new Map<string, string>();
  private readonly bodies = new Map<
    string,
    {
      eventId: bigint;
      entry: SessionEntry;
      runId: unknown;
      calls: ReadonlyMap<string, string>;
    }
  >();

  public constructor(private readonly sql: RuntimeSql) {
    this.eventWriter = new RuntimeEventWriter(sql, (scope, binding) =>
      this.validateBinding(scope, binding),
    );
  }

  /** Facts become publishable only after the owning storage transaction commits. */
  public get events(): readonly SessionRuntimeEvent[] {
    return this.eventWriter.events;
  }

  /** Finalizes a root only after every descendant result and ownership record has committed. */
  public completeCallTree(sessionId: string, rootId: string): ToolInvocationSummary {
    return completeRuntimeCallTree(this.sql, this, sessionId, rootId);
  }

  /**
   * 在统一写事务中按会话和 Entry ID 查重，正文相同则幂等返回，冲突时拒绝追加。
   * @returns 已有或新追加记录的无损数据库 ID；Entry 唯一性由本入口保证。
   */
  public appendEntry(sessionId: string, runId: string | null, captured: CapturedPiEntry): string {
    const existing = this.sql.get(
      "SELECT id, data_json FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?",
      sessionId,
      captured.id,
    );
    if (existing) {
      if (rowText(existing, "data_json") !== captured.json)
        throw inconsistent("同一 Pi Entry ID 的正文冲突。");
      return rowInteger(existing, "id").toString();
    }
    if (captured.parentId !== null && !this.hasEntry(sessionId, captured.parentId))
      throw inconsistent("Pi Entry 的父节点不存在。");
    if (captured.id === captured.parentId) throw inconsistent("Pi Entry 不能指向自身父节点。");
    return this.sql.records
      .appendEvent({
        sessionId,
        runId,
        toolInvocationId: null,
        seq: null,
        type: captured.recordType,
        dataId: captured.dataId,
        entryId: captured.id,
        parentEntryId: captured.parentId,
        createdAt: Date.now(),
        dataJson: captured.json,
      })
      .toString();
  }

  /** Creates the control row; its input and run.created must be supplied in this same write unit. */
  public createRun(sessionId: string, runId: string): RunSummary {
    const now = Date.now();
    this.sql.records.createRun(sessionId, runId, now);
    const key = scopeKey(sessionId, runId);
    this.createdRuns.set(key, { sessionId, runId });
    this.touchedRuns.set(key, { sessionId, runId });
    return this.requireRun(sessionId, runId);
  }

  /**
   * 按预期状态原子更新 Run 及业务结果码；终态须通过显式继续重开。
   * @param resultCode 取消意图或终态的稳定结果码，正常运行及正常完成时为空。
   * @returns 更新后的 Run 摘要；目标状态未变化时返回原摘要。
   * @throws 预期状态不符或状态转换不合法时拒绝更新。
   */
  public transitionRun(
    sessionId: string,
    runId: string,
    expected: RunStatus,
    status: RunStatus,
    resultCode: string | null = null,
  ): RunSummary {
    const run = this.requireRun(sessionId, runId);
    if (run.status !== expected) throw new ApiServiceError("SESSION_BUSY", "Run 状态已变化。");
    if (status === run.status) return run;
    if (!runTransitions[expected].includes(status)) throw inconsistent("不允许的 Run 状态变化。");
    const now = Date.now();
    const changed = this.sql.records.updateRun({
      sessionId,
      id: runId,
      expected,
      status,
      resultCode,
      now,
      finishedAt: terminalRuns.has(status) ? now : null,
    });
    if (changed !== 1) throw inconsistent("Run 条件更新失败。");
    this.touchedRuns.set(scopeKey(sessionId, runId), { sessionId, runId });
    const scope = { sessionId, runId, toolInvocationId: null };
    if (status === "cancelling") {
      this.emit(scope, { type: "run.cancel_requested", data: { version: 1, resultCode } });
    } else if (
      status === "completed" ||
      status === "failed" ||
      status === "cancelled" ||
      status === "interrupted"
    ) {
      this.emit(scope, { type: `run.${status}`, data: { version: 1, resultCode } });
    } else {
      this.emit(scope, {
        type: "run.status_changed",
        data: { version: 1, previousStatus: expected, status },
      });
    }
    return this.requireRun(sessionId, runId);
  }

  /** The Host must first prove continuation eligibility and wait for the previous operation to exit. */
  public reopenRun(
    sessionId: string,
    runId: string,
    entryId: string,
    targetEntryId: string,
  ): RunSummary {
    const run = this.requireRun(sessionId, runId);
    if (run.status !== "failed" && run.status !== "interrupted")
      throw new ApiServiceError("SESSION_CONTINUATION_INVALID", "Run 不符合继续条件。");
    if (!this.hasEntry(sessionId, entryId)) throw inconsistent("继续标记尚未保存。");
    const changed = this.sql.records.updateRun({
      sessionId,
      id: runId,
      expected: run.status,
      status: "pending",
      resultCode: null,
      now: Date.now(),
      finishedAt: null,
    });
    if (changed !== 1) throw inconsistent("Run 继续条件更新失败。");
    this.touchedRuns.set(scopeKey(sessionId, runId), { sessionId, runId });
    this.emit(
      { sessionId, runId, toolInvocationId: null },
      {
        type: "run.reopened",
        data: { version: 1, entryId, targetEntryId },
      },
    );
    return this.requireRun(sessionId, runId);
  }

  /**
   * 登记调用及声明正文，event_id 保存原始 Assistant 的数据库记录 ID。
   * @param input 固定调用身份及声明正文引用，messageId 为同 Session/Run 的 Assistant Pi Entry ID。
   * @returns 已持久化的调用摘要，保留协议消息身份。
   * @throws 当原始 Assistant 缺失、归属不符、Run 已停止或调用身份冲突时拒绝登记。
   */
  public registerInvocation(input: {
    id: string;
    sessionId: string;
    runId: string;
    messageId: string;
    toolCallId: string;
    toolName: string;
    parentInvocationId: string | null;
    entryId: string;
  }): ToolInvocationSummary {
    const run = this.requireRun(input.sessionId, input.runId);
    if (terminalRuns.has(run.status) || run.status === "cancelling")
      throw new ApiServiceError("TOOL_CALL_CONFLICT", "Run 已停止接受工具调用。");
    const assistant = this.body(input.sessionId, input.messageId);
    if (
      !assistant ||
      assistant.runId !== input.runId ||
      assistant.entry.type !== "message" ||
      assistant.entry.message.role !== "assistant"
    )
      throw inconsistent("工具调用缺少同一 Run 的原始 Assistant 记录。");
    const existing = this.sql.get(
      `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND event_id = ? AND tool_call_id = ?`,
      input.sessionId,
      assistant.eventId,
      input.toolCallId,
    );
    if (existing) {
      const invocation = invocationFromRow(existing);
      if (
        invocation.id !== input.id ||
        invocation.runId !== input.runId ||
        invocation.parentInvocationId !== input.parentInvocationId ||
        invocation.toolName !== input.toolName
      )
        throw new ApiServiceError("TOOL_CALL_CONFLICT", "调用身份冲突。");
      return invocation;
    }
    if (input.parentInvocationId) {
      const parent = this.requireInvocation(input.sessionId, input.parentInvocationId);
      if (
        parent.id === input.id ||
        parent.runId !== input.runId ||
        parent.messageId !== input.messageId ||
        parent.status !== "running" ||
        parent.finishedAt !== null
      )
        throw new ApiServiceError("TOOL_CALL_CONFLICT", "父调用不可用。");
    }
    const now = Date.now();
    this.sql.records.createInvocation({ ...input, eventId: assistant.eventId, now });
    this.touchedCalls.set(input.id, input.sessionId);
    this.emit(
      { sessionId: input.sessionId, runId: input.runId, toolInvocationId: input.id },
      {
        type: "tool.created",
        data: {
          version: 1,
          messageId: input.messageId,
          toolCallId: input.toolCallId,
          entryId: input.entryId,
        },
      },
    );
    return this.requireInvocation(input.sessionId, input.id);
  }

  public transitionInvocation(
    sessionId: string,
    id: string,
    expected: ToolInvocationStatus,
    status: ToolInvocationStatus,
  ): ToolInvocationSummary {
    const invocation = this.requireInvocation(sessionId, id);
    if (!invocation.runId || invocation.status !== expected)
      throw new ApiServiceError("TOOL_CALL_CONFLICT", "调用状态已变化或缺少 Run 归属。");
    if (status === expected) return invocation;
    if (!callTransitions[expected].includes(status)) throw inconsistent("不允许的调用状态变化。");
    const now = Date.now();
    const changed = this.sql.records.updateInvocation({
      sessionId,
      id,
      expected,
      status,
      now,
      finishedAt: terminalCalls.has(status) && invocation.parentInvocationId ? now : null,
    });
    if (changed !== 1) throw inconsistent("工具调用条件更新失败。");
    this.touchedCalls.set(id, sessionId);
    this.emit(
      { sessionId, runId: invocation.runId, toolInvocationId: id },
      {
        type: "tool.status_changed",
        data: {
          version: 1,
          messageId: invocation.messageId,
          toolCallId: invocation.toolCallId,
          previousStatus: expected,
          status,
        },
      },
    );
    return this.requireInvocation(sessionId, id);
  }

  /** 准备并提交事件；已有相同工具正文关联幂等返回，仅新事件分配序号并进入发布集合。 */
  public emit(scope: RuntimeScope, payload: RuntimeEventPayload): SessionRuntimeEvent {
    return this.emitPrepared(prepareRuntimeEvent(scope, payload));
  }

  /** 提交预编码正文；仍检查事务及归属，重复工具关联返回原事件，内容冲突时拒绝。 */
  public emitPrepared(event: PreparedRuntimeEvent): SessionRuntimeEvent {
    return this.eventWriter.emit(event);
  }

  /** Cross-record guards run before COMMIT; neither a JSON locator nor an FK proves all invariants. */
  public validate(): void {
    for (const { sessionId, runId } of this.createdRuns.values()) {
      const input = this.body(sessionId, runId);
      if (!input) throw inconsistent("Run 缺少原始输入。");
      const entry = input.entry;
      if (!(
        (entry.type === "message" && entry.message.role === "user") ||
        (entry.type === "custom_message" && entry.customType === "custom.plan.execute")
      ))
        throw inconsistent("Run ID 未指向原始问题或计划实施消息。");
      if (
        !this.events.some(
          (event) =>
            event.sessionId === sessionId && event.runId === runId && event.type === "run.created",
        )
      )
        throw inconsistent("新 Run 缺少创建事件。");
    }
    for (const { sessionId, runId } of this.touchedRuns.values()) {
      const run = this.requireRun(sessionId, runId);
      if (
        terminalRuns.has(run.status) &&
        this.sql.get(
          "SELECT id FROM tool_invocation WHERE session_id = ? AND finished_at IS NULL AND run_id = ? LIMIT 1",
          sessionId,
          runId,
        )
      )
        throw inconsistent("Run 结束前工具调用尚未收口。");
    }
    for (const [id, sessionId] of this.touchedCalls) {
      const invocation = this.requireInvocation(sessionId, id);
      if (!this.bindingRow(sessionId, id, "tool.created"))
        throw inconsistent("新调用缺少输入关联。");
      if (
        terminalCalls.has(invocation.status) &&
        !this.bindingRow(sessionId, id, "tool.result_committed")
      )
        throw inconsistent("调用终结前结果尚未保存。");
    }
  }

  private validateBinding(scope: RuntimeScope, payload: ToolBodyBinding): void {
    if (!scope.toolInvocationId) throw inconsistent("工具正文关联缺少调用身份。");
    const invocation = this.requireInvocation(scope.sessionId, scope.toolInvocationId);
    const body = this.body(scope.sessionId, payload.data.entryId);
    if (!body) throw inconsistent("工具关联的正文尚未保存。");
    if (body.runId !== scope.runId) throw inconsistent("工具正文跨 Run 关联。");
    validateToolBody(invocation, payload, body.entry, body.calls);
    if (
      payload.type === "tool.input_committed" &&
      (invocation.status !== "pending" || invocation.startedAt !== null)
    )
      throw inconsistent("审批或分发后不能更换调用输入。");
  }

  private requireRun(sessionId: string, id: string): RunSummary {
    const row = this.sql.get("SELECT * FROM run WHERE session_id = ? AND id = ?", sessionId, id);
    if (!row) throw new ApiServiceError("RUN_NOT_FOUND", "Run 不存在。");
    return runFromRow(row);
  }

  private requireInvocation(sessionId: string, id: string): ToolInvocationSummary {
    const row = this.sql.get(
      `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND id = ?`,
      sessionId,
      id,
    );
    if (!row) throw new ApiServiceError("TOOL_INVOCATION_NOT_FOUND", "工具调用不存在。");
    return invocationFromRow(row);
  }

  private body(sessionId: string, id: string) {
    const key = scopeKey(sessionId, id);
    const existing = this.bodies.get(key);
    if (existing) return existing;
    const row = this.sql.get(
      "SELECT id, run_id, data_json FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?",
      sessionId,
      id,
    );
    if (!row) return undefined;
    const entry = JSON.parse(rowText(row, "data_json")) as SessionEntry;
    const calls = new Map<string, string>();
    if (entry.type === "message" && entry.message.role === "assistant")
      for (const block of entry.message.content)
        if (block.type === "toolCall") {
          if (calls.has(block.id)) throw inconsistent("Assistant 工具调用 ID 重复。");
          calls.set(block.id, block.name);
        }
    const body = { eventId: rowInteger(row, "id"), entry, runId: row["run_id"], calls };
    this.bodies.set(key, body);
    return body;
  }

  private hasEntry(sessionId: string, id: string): boolean {
    return !!this.sql.get(
      "SELECT id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?",
      sessionId,
      id,
    );
  }

  private bindingRow(sessionId: string, invocationId: string, type: string) {
    return this.sql.get(
      "SELECT id FROM run_event WHERE session_id = ? AND tool_invocation_id = ? AND type = ?",
      sessionId,
      invocationId,
      type,
    );
  }
}

function scopeKey(sessionId: string, runId: string): string {
  return JSON.stringify([sessionId, runId]);
}
