import type { Statement } from "better-sqlite3";
import {
  runSummarySchema,
  toolInvocationSummarySchema,
  type RunSummary,
  type ToolInvocationSummary,
} from "@meerkat/protocol";

import type { MeerkatDatabase } from "../../storage/database.js";
import { ApiServiceError } from "../../server/errors.js";
import { RuntimeRecords, assertRunState, assertInvocationState } from "./runtime-records.js";

export type RuntimeRow = Record<string, unknown>;

/** Shared prepared statements for the runtime's single SQLite connection. */
export class RuntimeSql {
  private readonly statements = new Map<string, Statement>();
  public readonly records: RuntimeRecords;

  public constructor(public readonly database: MeerkatDatabase) {
    this.records = new RuntimeRecords(database.client);
  }

  /** 仅准备只读语句，整数保持 bigint；修改必须使用 records 的类型化入口。 */
  public statement(query: string): Statement {
    let statement = this.statements.get(query);
    if (!statement) {
      statement = this.database.client.prepare(query).safeIntegers(true);
      if (!statement.readonly) throw inconsistent("控制记录写入必须经过类型化校验入口。");
      this.statements.set(query, statement);
    }
    return statement;
  }

  public get(query: string, ...parameters: unknown[]): RuntimeRow | undefined {
    return this.statement(query).get(...parameters) as RuntimeRow | undefined;
  }
}

/** Storage errors contain a safe explanation, never native message bodies or SQL parameters. */
export function inconsistent(message: string): ApiServiceError {
  return new ApiServiceError("STORAGE_CONSISTENCY_ERROR", message);
}

export function rowText(row: RuntimeRow, field: string): string {
  const value = row[field];
  if (typeof value !== "string") throw inconsistent("存储字段类型不一致。");
  return value;
}

export function rowNullableText(row: RuntimeRow, field: string): string | null {
  return row[field] === null ? null : rowText(row, field);
}

export function rowInteger(row: RuntimeRow, field: string): bigint {
  const value = row[field];
  if (typeof value !== "bigint") throw inconsistent("存储整数未使用无损读取。");
  return value;
}

export function rowTime(row: RuntimeRow, field: string): string {
  const milliseconds = rowInteger(row, field);
  const value = Number(milliseconds);
  if (!Number.isSafeInteger(value)) throw inconsistent("存储时间超出有效范围。");
  return new Date(value).toISOString();
}

export function rowNullableTime(row: RuntimeRow, field: string): string | null {
  return row[field] === null ? null : rowTime(row, field);
}

export function runFromRow(row: RuntimeRow): RunSummary {
  const run = runSummarySchema.parse({
    id: rowText(row, "id"),
    sessionId: rowText(row, "session_id"),
    status: rowText(row, "status"),
    createdAt: rowTime(row, "created_at"),
    updatedAt: rowTime(row, "updated_at"),
    startedAt: rowNullableTime(row, "started_at"),
    finishedAt: rowNullableTime(row, "finished_at"),
    resultCode: rowNullableText(row, "result_code"),
  });
  assertRunState(run.status, run.finishedAt);
  return run;
}

/**
 * 投影调用元数据及关联 Assistant 的 Pi Entry ID，不读取完整正文或为每条调用追加查询。
 * @param alias 调用表或 CTE 的内部 SQL 别名；只能传入代码中固定的标识符。
 * @returns SELECT 列片段，其中 assistant_entry_id 仅用于协议 messageId，不重复持久化。
 */
export function invocationColumns(alias = "tool_invocation"): string {
  return `${alias}.*, (SELECT assistant.entry_id
    FROM run_event AS assistant WHERE assistant.id = ${alias}.event_id) AS assistant_entry_id`;
}

/**
 * 将 invocationColumns 返回的调用行投影为协议摘要，messageId 保留 Pi Entry 身份语义。
 * 缺少关联消息身份或字段类型不符时抛出存储一致性错误。
 */
export function invocationFromRow(row: RuntimeRow): ToolInvocationSummary {
  const invocation = toolInvocationSummarySchema.parse({
    id: rowText(row, "id"),
    sessionId: rowText(row, "session_id"),
    runId: rowNullableText(row, "run_id"),
    messageId: rowText(row, "assistant_entry_id"),
    toolCallId: rowText(row, "tool_call_id"),
    toolName: rowText(row, "tool_name"),
    parentInvocationId: rowNullableText(row, "parent_invocation_id"),
    status: rowText(row, "status"),
    createdAt: rowTime(row, "created_at"),
    updatedAt: rowTime(row, "updated_at"),
    startedAt: rowNullableTime(row, "started_at"),
    finishedAt: rowNullableTime(row, "finished_at"),
  });
  assertInvocationState(
    invocation.status,
    invocation.finishedAt,
    invocation.id,
    invocation.parentInvocationId,
  );
  return invocation;
}
