import type BetterSqlite3 from "better-sqlite3";
import type { Statement } from "better-sqlite3";
import { z } from "zod";
import {
  runStatusSchema,
  toolInvocationStatusSchema,
  toolApprovalStatusSchema,
  type ToolInvocationStatus,
  type ToolApprovalStatus,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import { isPiEntryRecordType } from "../../storage/run-event-type.js";

// 身份字段只定位已有 Run，创建时间不进入更新契约；拒绝调用方传入额外修改字段。
const runUpdateSchema = z
  .object({
    sessionId: z.string().min(1),
    id: z.string().min(1),
    expected: runStatusSchema,
    status: runStatusSchema,
    resultCode: z.string().nullable(),
    finishedAt: z.number().int().safe().nullable(),
    now: z.number().int().safe(),
  })
  .strict();

// 调用身份只用于定位，更新契约拒绝归属、原始消息、父节点及创建时间等额外字段。
const invocationUpdateSchema = z
  .object({
    sessionId: z.string().min(1),
    id: z.string().min(1),
    expected: toolInvocationStatusSchema,
    status: toolInvocationStatusSchema,
    finishedAt: z.number().int().safe().nullable(),
    now: z.number().int().safe(),
  })
  .strict();

declare const runtimeJson: unique symbol;
/** 只能由对象序列化边界产生的 JSON；写事务无需再次解析完整正文。 */
export type RuntimeJson = string & { readonly [runtimeJson]: true };

function invalid(message: string): never {
  throw new ApiServiceError("STORAGE_CONSISTENCY_ERROR", message);
}

/** 序列化对象并拒绝顶层数组、标量或自定义序列化产生的非对象结果；序列化错误向上传递。 */
export function serializeRuntimeData(value: unknown): RuntimeJson {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    invalid("运行记录必须保存 JSON 对象。");
  const json = JSON.stringify(value);
  if (!json?.startsWith("{")) invalid("运行记录序列化结果必须是 JSON 对象。");
  return json as RuntimeJson;
}

/** Run 的结束时间与终态必须同时存在或同时缺失；也用于读取时拒绝不一致记录。 */
export function assertRunState(status: unknown, finishedAt: unknown): void {
  if (finishedAt === undefined) invalid("Run 结束时间字段缺失。");
  if (!runStatusSchema.safeParse(status).success) invalid("Run 状态无效。");
  const terminal = ["completed", "failed", "cancelled", "interrupted"].includes(status as string);
  if (terminal !== (finishedAt !== null)) invalid("Run 状态与结束时间不一致。");
}

/** 根调用允许终态尚未收口；有结束时间的调用必须处于终态，父调用不得指向自身。 */
export function assertInvocationState(
  status: unknown,
  finishedAt: unknown,
  id?: string,
  parentId?: string | null,
): void {
  if (finishedAt === undefined) invalid("工具调用结束时间字段缺失。");
  if (!toolInvocationStatusSchema.safeParse(status).success) invalid("工具调用状态无效。");
  if (id !== undefined && parentId === id) invalid("工具调用不能指向自身父节点。");
  if (
    finishedAt !== null &&
    !["succeeded", "failed", "cancelled", "unknown"].includes(status as string)
  )
    invalid("未终结的工具调用不能有结束时间。");
}

/** 审批只在 pending 时缺少处理时间；状态与时间必须在同一事务内更新。 */
export function assertApprovalState(status: unknown, resolvedAt: unknown): void {
  if (resolvedAt === undefined) invalid("审批处理时间字段缺失。");
  if (!toolApprovalStatusSchema.safeParse(status).success) invalid("审批状态无效。");
  if ((status === "pending") !== (resolvedAt === null)) invalid("审批状态与处理时间不一致。");
}

/**
 * 控制表的类型化写入边界；字段与跨记录校验均在调用方持有的同步写事务内执行。
 * 事件只追加，Run 与调用只更新固定状态和时间字段；原生连接仅供存储基础设施使用。
 */
export class RuntimeRecords {
  private readonly statements = new Map<string, Statement>();

  public constructor(private readonly client: BetterSqlite3.Database) {}

  /** 首次创建时固定 Run 身份及创建时间；主键冲突时拒绝覆盖已有记录。 */
  public createRun(sessionId: string, id: string, now: number): void {
    this.statement(
      "INSERT INTO run(id, session_id, status, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?)",
    ).run(id, sessionId, now, now);
  }

  /**
   * 仅更新状态及运行时间；sessionId/id 只用于定位，身份和 created_at 永不出现在 SET 中。
   * @param input 已有 Run 的定位、预期状态及允许修改的字段；额外字段或无效状态/时间会被拒绝。
   * @returns 实际变更行数，零表示记录不存在或预期状态已变化。
   * @throws 更新参数无效、状态与结束时间不匹配或调用方未持有写事务。
   */
  public updateRun(input: z.input<typeof runUpdateSchema>): number {
    const parsed = runUpdateSchema.safeParse(input);
    if (!parsed.success) invalid("Run 更新参数无效；身份和创建时间不能修改。");
    const update = parsed.data;
    assertRunState(update.status, update.finishedAt);
    return this.statement(
      "UPDATE run SET status = ?, result_code = ?, updated_at = ?, started_at = CASE WHEN ? = 'running' THEN COALESCE(started_at, ?) ELSE started_at END, finished_at = ? WHERE session_id = ? AND id = ? AND status = ?",
    ).run(
      update.status,
      update.resultCode,
      update.now,
      update.status,
      update.now,
      update.finishedAt,
      update.sessionId,
      update.id,
      update.expected,
    ).changes;
  }

  /**
   * 登记属于当前 Run 的初始调用；原始事件必须为同 Session/Run 的 Assistant 消息。
   * 父调用必须属于同一原始事件、正在运行且尚未结束；缺失 Run、归属不符或自指时拒绝写入。
   */
  public createInvocation(input: {
    id: string;
    sessionId: string;
    runId: string;
    eventId: bigint;
    toolCallId: string;
    toolName: string;
    parentInvocationId: string | null;
    now: number;
  }): void {
    if (typeof input.runId !== "string" || !input.runId) invalid("新工具调用必须归属 Run。");
    assertInvocationState("pending", null, input.id, input.parentInvocationId);
    if (
      !this.statement(
        `SELECT id FROM run_event
         WHERE id = ? AND session_id = ? AND run_id = ? AND type = 'pi.message'
           AND json_type(data_json, '$.id') = 'text'
           AND json_extract(data_json, '$.type') = 'message'
           AND json_extract(data_json, '$.message.role') = 'assistant'`,
      ).get(input.eventId, input.sessionId, input.runId)
    )
      invalid("工具调用缺少同一 Run 的原始 Assistant 记录。");
    if (
      input.parentInvocationId !== null &&
      !this.statement(
        `SELECT id FROM tool_invocation
         WHERE id = ? AND session_id = ? AND run_id = ? AND event_id = ?
           AND status = 'running' AND finished_at IS NULL`,
      ).get(input.parentInvocationId, input.sessionId, input.runId, input.eventId)
    )
      invalid("工具调用的父调用不可用。");
    this.statement(
      "INSERT INTO tool_invocation(id, session_id, run_id, event_id, tool_call_id, tool_name, parent_invocation_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    ).run(
      input.id,
      input.sessionId,
      input.runId,
      input.eventId,
      input.toolCallId,
      input.toolName,
      input.parentInvocationId,
      input.now,
      input.now,
    );
  }

  /**
   * 仅按定位与预期状态更新调用状态和时间，额外字段或无效状态/时间会被拒绝。
   * @returns 实际变更行数；记录不存在、预期状态不符或缺少 Run 归属时返回零。
   */
  public updateInvocation(input: z.input<typeof invocationUpdateSchema>): number {
    const parsed = invocationUpdateSchema.safeParse(input);
    if (!parsed.success) invalid("工具调用更新参数无效；身份和创建时间不能修改。");
    const update = parsed.data;
    assertInvocationState(update.status, update.finishedAt);
    return this.statement(
      "UPDATE tool_invocation SET status = ?, updated_at = ?, started_at = CASE WHEN ? = 'running' THEN COALESCE(started_at, ?) ELSE started_at END, finished_at = ? WHERE session_id = ? AND id = ? AND status = ? AND run_id IS NOT NULL",
    ).run(
      update.status,
      update.now,
      update.status,
      update.now,
      update.finishedAt,
      update.sessionId,
      update.id,
      update.expected,
    ).changes;
  }

  /** 为已验证完成的根调用填写结束时间；缺失、无 Run 归属、状态变化或已收口时返回 undefined。 */
  public finishInvocation(
    sessionId: string,
    id: string,
    status: ToolInvocationStatus,
    now: number,
  ) {
    assertInvocationState(status, now);
    return this.statement(
      "UPDATE tool_invocation SET finished_at = ?, updated_at = ? WHERE session_id = ? AND id = ? AND status = ? AND finished_at IS NULL AND run_id IS NOT NULL RETURNING *",
    ).get(now, now, sessionId, id, status) as Record<string, unknown> | undefined;
  }

  /** 创建尚未处理的审批，处理时间保持为空。 */
  public createApproval(
    id: string,
    invocationId: string,
    now: number,
    expiresAt: number | null,
  ): void {
    this.statement(
      "INSERT INTO tool_approval(id, tool_invocation_id, status, requested_at, expires_at) VALUES (?, ?, 'pending', ?, ?)",
    ).run(id, invocationId, now, expiresAt);
  }

  /** 同时更新最终决定及处理时间；返回实际变更行数，重复决定由业务入口处理。 */
  public resolveApproval(
    id: string,
    status: Exclude<ToolApprovalStatus, "pending">,
    now: number,
    resultCode: string | null,
  ): number {
    assertApprovalState(status, now);
    return this.statement(
      "UPDATE tool_approval SET status = ?, resolved_at = ?, result_code = ? WHERE id = ? AND status = 'pending'",
    ).run(status, now, resultCode, id).changes;
  }

  /**
   * 检查作用域后追加；Run 内只允许原生 Entry 或带序号的公开事件。
   * 公开序号由 RuntimeEventWriter 在同一事务内递增分配，与自增记录 ID 同序。
   * 内置 Custom 使用登记名称；业务身份、Entry 身份、父节点与同一快照的正文一并提交。
   * 正文必须由对象序列化边界生成；分类、调用归属或工具正文关联不符时拒绝追加。
   * 不提供事件更新入口，修正通过追加新事实表达。
   */
  public appendEvent(input: {
    sessionId: string;
    runId: string | null;
    toolInvocationId: string | null;
    seq: bigint | null;
    type: string;
    dataId: string | null;
    entryId: string | null;
    parentEntryId: string | null;
    createdAt: number;
    dataJson: RuntimeJson;
  }): bigint {
    const nativeEntry = isPiEntryRecordType(input.type);
    if (
      input.dataId !== null &&
      (!nativeEntry || typeof input.dataId !== "string" || !input.dataId)
    )
      invalid("业务对象身份必须是原生 Entry 的非空字符串或 null。");
    if ((input.type.startsWith("pi.") || input.type.startsWith("custom.")) && !nativeEntry)
      invalid("不支持的 Pi 记录类型。");
    if (
      input.runId === undefined ||
      input.toolInvocationId === undefined ||
      input.seq === undefined
    )
      invalid("运行记录作用域字段缺失。");
    if (input.seq !== null && (input.seq <= 0n || input.runId === null))
      invalid("公开事件序号必须为正数并归属 Run。");
    if (input.runId !== null && !nativeEntry && input.seq === null)
      invalid("Run 内非原生记录必须携带公开事件序号。");
    if (nativeEntry && (input.seq !== null || input.toolInvocationId !== null))
      invalid("原生记录不能携带公开序号或调用关联。");
    if (
      input.toolInvocationId !== null &&
      !this.statement(
        "SELECT id FROM tool_invocation WHERE id = ? AND session_id = ? AND run_id IS ?",
      ).get(input.toolInvocationId, input.sessionId, input.runId)
    )
      invalid("工具事件跨会话或 Run 关联。");
    if (
      input.type === "tool.created" ||
      input.type === "tool.input_committed" ||
      input.type === "tool.result_committed"
    ) {
      // 仅查询小型关联事件中的 Entry 身份，不把原生正文读入或重复解析到 JavaScript。
      if (
        input.toolInvocationId === null ||
        !this.statement(
          `SELECT id FROM run_event
           WHERE session_id = ? AND run_id IS ? AND entry_id IS NOT NULL
             AND entry_id = json_extract(?, '$.entryId') AND json_type(?, '$.entryId') = 'text'
           LIMIT 1`,
        ).get(input.sessionId, input.runId, input.dataJson, input.dataJson)
      )
        invalid("工具关联的正文缺失或跨会话、Run 关联。");
    }
    if (nativeEntry) {
      if (typeof input.entryId !== "string" || !input.entryId) invalid("原生 Entry 必须携带身份。");
      if (
        input.parentEntryId !== null &&
        (typeof input.parentEntryId !== "string" || !input.parentEntryId)
      )
        invalid("原生 Entry 的父节点必须是非空身份或 null。");
      if (input.parentEntryId === input.entryId) invalid("Pi Entry 不能指向自身父节点。");
    } else if (input.entryId !== null || input.parentEntryId !== null) {
      invalid("非 Entry 记录不能携带 Entry 身份或父节点。");
    }
    return this.statement(
      "INSERT INTO run_event(session_id, run_id, tool_invocation_id, seq, type, data_id, entry_id, parent_entry_id, created_at, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      input.sessionId,
      input.runId,
      input.toolInvocationId,
      input.seq,
      input.type,
      input.dataId,
      input.entryId,
      input.parentEntryId,
      input.createdAt,
      input.dataJson,
    ).lastInsertRowid as bigint;
  }

  /** 在同一事务中按依赖顺序移除会话记录；不删除会话元数据。 */
  public deleteSession(sessionId: string): void {
    for (const table of ["run_event", "tool_invocation", "run"])
      this.statement(`DELETE FROM ${table} WHERE session_id = ?`).run(sessionId);
  }

  private statement(query: string): Statement {
    if (!this.client.inTransaction) invalid("控制记录必须在统一写事务中修改。");
    let statement = this.statements.get(query);
    if (!statement) {
      statement = this.client.prepare(query).safeIntegers(true);
      this.statements.set(query, statement);
    }
    return statement;
  }
}
