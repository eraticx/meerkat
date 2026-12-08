import {
  sessionRuntimeEventSchema,
  type RuntimeEventPayload,
  type SessionRuntimeEvent,
} from "@meerkat/protocol";

import { ApiServiceError } from "../../server/errors.js";
import type { ToolBodyBinding } from "./runtime-call-body.js";
import type { RuntimeScope } from "./runtime-storage.js";
import {
  inconsistent,
  rowInteger,
  rowNullableText,
  rowText,
  rowTime,
  type RuntimeSql,
} from "./runtime-sql.js";
import { serializeRuntimeData, type RuntimeJson } from "./runtime-records.js";

/** Validated payload encoded before entering a potentially expensive SQLite write boundary. */
export interface PreparedRuntimeEvent {
  readonly event: SessionRuntimeEvent;
  readonly createdAt: number;
  readonly json: RuntimeJson;
}

/** Freezes one event payload; its database ID and Run sequence are assigned only by the writer. */
export function prepareRuntimeEvent(
  scope: RuntimeScope,
  payload: RuntimeEventPayload,
): PreparedRuntimeEvent {
  const createdAt = Date.now();
  const parsed = sessionRuntimeEventSchema.safeParse({
    ...scope,
    ...payload,
    id: "1",
    seq: scope.runId === null ? null : "1",
    createdAt: new Date(createdAt).toISOString(),
  });
  if (!parsed.success) throw parsed.error;
  const event = parsed.data;
  return Object.freeze({ event, createdAt, json: serializeRuntimeData(event.data) });
}

/** Per-transaction event writer with one indexed sequence lookup per Run, never per chunk. */
export class RuntimeEventWriter {
  public readonly events: SessionRuntimeEvent[] = [];
  private readonly sequences = new Map<string, bigint>();

  public constructor(
    private readonly sql: RuntimeSql,
    private readonly validateBinding: (scope: RuntimeScope, binding: ToolBodyBinding) => void,
  ) {}

  /**
   * 在同步写事务内追加已校验事件；工具正文关联按 Session/调用/类型查重。
   * @returns 新事件或内容完全相同的已有关联；幂等返回保留原 ID、seq、时间，不再次发布。
   * @throws 未持有写事务、作用域无效、关联正文冲突或首次绑定不符合当前调用阶段。
   */
  public emit(prepared: PreparedRuntimeEvent): SessionRuntimeEvent {
    if (!this.sql.database.client.inTransaction) throw inconsistent("事件必须在统一写事务中提交。");
    const { event, json, createdAt } = prepared;
    if (
      event.runId !== null &&
      !this.sql.get(
        "SELECT id FROM run WHERE session_id = ? AND id = ?",
        event.sessionId,
        event.runId,
      )
    )
      throw new ApiServiceError("RUN_NOT_FOUND", "Run 不存在。");
    if (event.toolInvocationId !== null) {
      const invocation = this.sql.get(
        "SELECT run_id FROM tool_invocation WHERE session_id = ? AND id = ?",
        event.sessionId,
        event.toolInvocationId,
      );
      if (!invocation || rowNullableText(invocation, "run_id") !== event.runId)
        throw inconsistent("工具事件跨会话或 Run 关联。");
    }
    if (
      event.type === "tool.created" ||
      event.type === "tool.input_committed" ||
      event.type === "tool.result_committed"
    ) {
      // 必须先查重再校验首次提交阶段、分配 seq；已运行的调用也允许重试同一固定输入。
      const existing = this.sql.get(
        `SELECT id, run_id, seq, created_at, data_json FROM run_event
         WHERE session_id = ? AND tool_invocation_id = ? AND type = ?`,
        event.sessionId,
        event.toolInvocationId,
        event.type,
      );
      if (existing) {
        if (
          rowNullableText(existing, "run_id") !== event.runId ||
          rowText(existing, "data_json") !== json
        )
          throw inconsistent("同一调用的正文关联冲突，不允许更换已提交的关联。");
        return {
          ...event,
          id: rowInteger(existing, "id").toString(),
          seq: rowInteger(existing, "seq").toString(),
          createdAt: rowTime(existing, "created_at"),
        };
      }
      this.validateBinding(event, event);
    }
    let seq: bigint | null = null;
    if (event.runId !== null) {
      const key = JSON.stringify([event.sessionId, event.runId]);
      let previous = this.sequences.get(key);
      if (previous === undefined) {
        const row = this.sql.get(
          "SELECT seq FROM run_event WHERE session_id = ? AND run_id = ? AND seq IS NOT NULL ORDER BY seq DESC LIMIT 1",
          event.sessionId,
          event.runId,
        );
        previous = row ? rowInteger(row, "seq") : 0n;
      }
      seq = previous + 1n;
      this.sequences.set(key, seq);
    }
    const id = this.sql.records.appendEvent({
      sessionId: event.sessionId,
      runId: event.runId,
      toolInvocationId: event.toolInvocationId,
      seq,
      type: event.type,
      dataId: null,
      entryId: null,
      parentEntryId: null,
      createdAt,
      dataJson: json,
    });
    const committed = {
      ...event,
      id: id.toString(),
      seq: seq?.toString() ?? null,
    };
    this.events.push(committed);
    return committed;
  }
}
