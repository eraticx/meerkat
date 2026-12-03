import { z } from "zod";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  toolInvocationDetailSchema,
  toolInvocationIdsSchema,
  type RunSummary,
  type ToolInvocationDetail,
  type ToolInvocationSummary,
} from "@meerkat/protocol";

import { ApiServiceError } from "../../server/errors.js";
import {
  inconsistent,
  invocationColumns,
  invocationFromRow,
  runFromRow,
  type RuntimeRow,
} from "./runtime-sql.js";
import { validateToolBody, type ToolBodyBinding } from "./runtime-call-body.js";
import type { SessionRuntimeStorage } from "./runtime-storage.js";

const cursorSchema = z
  .object({
    version: z.literal(1),
    sessionId: z.string(),
    runId: z.string().nullable(),
    parent: z.string().nullable(),
    createdAt: z.number().int().safe(),
    id: z.string().min(1),
  })
  .strict();

/** Request-scoped body detail and its canonical result locator; never retained as a Session cache. */
export interface InvocationBodies {
  detail: ToolInvocationDetail;
  resultEntryId: string | null;
}

interface AssistantCalls {
  names: Map<string, string>;
  arguments: Map<string, unknown>;
}

/** Indexed control/inspection queries; none construct an in-memory Pi Session. */
export class RuntimeQueries {
  public constructor(private readonly storage: SessionRuntimeStorage) {}

  /** Reads exact call metadata in one indexed batch; missing or foreign Session IDs fail the whole request. */
  public invocationSummaries(sessionId: string, input: readonly string[]) {
    const ids = [...new Set(toolInvocationIdsSchema.parse(input))];
    const rows = this.storage.sql
      .statement(
        `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND id IN (SELECT value FROM json_each(?))`,
      )
      .all(sessionId, JSON.stringify(ids)) as RuntimeRow[];
    if (rows.length !== ids.length)
      throw new ApiServiceError("TOOL_INVOCATION_NOT_FOUND", "工具调用不存在。");
    return rows.map(invocationFromRow);
  }

  /** Pages only unfinished controls through their partial Session/ID index, independently of historical call volume. */
  public unfinishedInvocations(sessionId: string, runId: string, after = "", limit = 32) {
    if (!this.storage.getRun(sessionId, runId))
      throw new ApiServiceError("RUN_NOT_FOUND", "Run 不存在。");
    const size = checkedLimit(limit);
    const rows = this.storage.sql
      .statement(
        `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND finished_at IS NULL AND run_id = ? AND id > ? ORDER BY id LIMIT ?`,
      )
      .all(sessionId, runId, after, size + 1) as RuntimeRow[];
    const toolInvocations = rows.slice(0, size).map(invocationFromRow);
    return {
      toolInvocations,
      nextCursor: rows.length > size ? (toolInvocations.at(-1)?.id ?? null) : null,
    };
  }

  /** Resolves immutable body locators in one indexed batch without materializing input/result JSON. */
  public invocationLocators(sessionId: string, calls: readonly ToolInvocationSummary[]) {
    calls = calls.filter((call) => call.runId !== null);
    const links = new Map<string, Map<string, string>>();
    for (const event of this.storage.invocationBindings(
      sessionId,
      calls.map((call) => call.id),
    )) {
      if (
        !event.toolInvocationId ||
        !(
          event.type === "tool.created" ||
          event.type === "tool.input_committed" ||
          event.type === "tool.result_committed"
        )
      )
        throw inconsistent("调用正文批次包含无效关联。");
      const byType = links.get(event.toolInvocationId) ?? new Map<string, string>();
      byType.set(event.type, event.data.entryId);
      links.set(event.toolInvocationId, byType);
    }
    return calls.map((call) => {
      const link = links.get(call.id);
      const inputEntryId = link?.get("tool.input_committed") ?? link?.get("tool.created");
      if (call.runId === null || !inputEntryId) throw inconsistent("当前调用缺少原生正文关联。");
      return {
        invocationId: call.id,
        inputEntryId,
        resultEntryId: link?.get("tool.result_committed") ?? null,
      };
    });
  }

  public listRuns(sessionId: string, cursor?: string, limit = 20) {
    const scope = { sessionId, runId: null, parent: "runs" };
    const after = decodeCursor(scope, cursor);
    const where = after ? " AND (created_at, id) < (?, ?)" : "";
    const rows = this.storage.sql
      .statement(
        `SELECT * FROM run WHERE session_id = ?${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(
        sessionId,
        ...(after ? [after.createdAt, after.id] : []),
        checkedLimit(limit) + 1,
      ) as RuntimeRow[];
    const runs = rows.slice(0, limit).map(runFromRow);
    return { runs, nextCursor: nextCursor(scope, runs, rows.length > limit) };
  }

  public listInvocations(input: {
    sessionId: string;
    runId: string;
    parentInvocationId?: string | null;
    cursor?: string;
    limit?: number;
  }) {
    if (!this.storage.getRun(input.sessionId, input.runId))
      throw new ApiServiceError("RUN_NOT_FOUND", "Run 不存在。");
    const scope = {
      sessionId: input.sessionId,
      runId: input.runId,
      parent: input.parentInvocationId === undefined ? "all" : input.parentInvocationId,
    };
    const after = decodeCursor(scope, input.cursor);
    const limit = checkedLimit(input.limit ?? 20);
    const filtered = input.parentInvocationId !== undefined;
    const rows = this.storage.sql
      .statement(
        `SELECT ${invocationColumns()} FROM tool_invocation WHERE session_id = ? AND run_id = ?${filtered ? " AND parent_invocation_id IS ?" : ""}${after ? " AND (created_at, id) > (?, ?)" : ""} ORDER BY created_at, id LIMIT ?`,
      )
      .all(
        input.sessionId,
        input.runId,
        ...(filtered ? [input.parentInvocationId] : []),
        ...(after ? [after.createdAt, after.id] : []),
        limit + 1,
      ) as RuntimeRow[];
    const toolInvocations = rows.slice(0, limit).map(invocationFromRow);
    return { toolInvocations, nextCursor: nextCursor(scope, toolInvocations, rows.length > limit) };
  }

  /** Resolves the exact declared/effective body and final result through two indexed associations. */
  public invocationDetail(sessionId: string, id: string): ToolInvocationDetail {
    const invocation = this.storage.getInvocation(sessionId, id);
    if (!invocation) throw new ApiServiceError("TOOL_INVOCATION_NOT_FOUND", "工具调用不存在。");
    const resolved = this.invocationBodies(sessionId, [invocation]).get(id);
    if (!resolved) throw inconsistent("调用正文批次缺少目标调用。");
    return resolved.detail;
  }

  /**
   * Resolves up to 32 selected current-runtime calls through indexed bindings and pre-admitted body batches.
   * Shared Assistant bodies and ToolCall maps are decoded once; missing/conflicting links fail closed.
   */
  public invocationBodies(
    sessionId: string,
    invocations: readonly ToolInvocationSummary[],
  ): Map<string, InvocationBodies> {
    if (
      invocations.length > 32 ||
      invocations.some((call) => call.sessionId !== sessionId || call.runId === null)
    )
      throw inconsistent("调用正文批次超出范围或缺少 Run 归属。");
    const callsById = new Map(invocations.map((call) => [call.id, call]));
    const bindings = new Map<string, Map<ToolBodyBinding["type"], ToolBodyBinding>>();
    for (const event of this.storage.invocationBindings(
      sessionId,
      invocations.map((call) => call.id),
    )) {
      if (
        !event.toolInvocationId ||
        !(
          event.type === "tool.created" ||
          event.type === "tool.input_committed" ||
          event.type === "tool.result_committed"
        )
      )
        throw inconsistent("调用正文关联类型无效。");
      const call = callsById.get(event.toolInvocationId);
      if (!call || event.runId !== call.runId) throw inconsistent("调用正文关联跨 Run。");
      const byType = bindings.get(call.id) ?? new Map<ToolBodyBinding["type"], ToolBodyBinding>();
      if (byType.has(event.type)) throw inconsistent("调用正文关联重复。");
      byType.set(event.type, event);
      bindings.set(call.id, byType);
    }
    const bodyIds = new Set<string>();
    for (const byType of bindings.values()) {
      const input = byType.get("tool.input_committed") ?? byType.get("tool.created");
      const result = byType.get("tool.result_committed");
      if (input) bodyIds.add(input.data.entryId);
      if (result) bodyIds.add(result.data.entryId);
    }
    const entries = this.storage.entriesById(sessionId, [...bodyIds]);
    const callsByEntry = new Map<string, AssistantCalls>();
    for (const entry of entries.values()) {
      if (entry.type !== "message" || entry.message.role !== "assistant") continue;
      const calls: AssistantCalls = { names: new Map(), arguments: new Map() };
      for (const block of entry.message.content) {
        if (block.type !== "toolCall") continue;
        if (calls.names.has(block.id)) throw inconsistent("Assistant 工具调用 ID 重复。");
        calls.names.set(block.id, block.name);
        calls.arguments.set(block.id, block.arguments);
      }
      callsByEntry.set(entry.id, calls);
    }
    const resolved = new Map<string, InvocationBodies>();
    for (const invocation of invocations) {
      const byType = bindings.get(invocation.id);
      const declared = byType?.get("tool.created");
      const effective = byType?.get("tool.input_committed");
      const result = byType?.get("tool.result_committed");
      if (!declared) throw inconsistent("调用缺少声明输入关联。");
      const read = (binding: ToolBodyBinding) => {
        const entry = entries.get(binding.data.entryId);
        if (!entry) throw inconsistent("调用关联的正文缺失。");
        return this.resolveBody(invocation, binding, entry, callsByEntry.get(entry.id));
      };
      const output = result ? read(result) : null;
      if (output === null && invocation.finishedAt !== null)
        throw inconsistent("已完成调用缺少结果正文。");
      resolved.set(invocation.id, {
        resultEntryId: result?.data.entryId ?? null,
        detail: toolInvocationDetailSchema.parse({
          ...invocation,
          input: read(effective ?? declared),
          result: output,
          inputAvailability:
            effective || invocation.startedAt !== null || invocation.status === "waiting_approval"
              ? "confirmed"
              : "declared",
          resultAvailability: output === null ? "pending" : "available",
        }),
      });
    }
    return resolved;
  }

  private resolveBody(
    invocation: ToolInvocationSummary,
    binding: ToolBodyBinding,
    entry: SessionEntry,
    calls?: AssistantCalls,
  ) {
    validateToolBody(invocation, binding, entry, calls?.names);
    if (entry.type === "custom" && entry.data && typeof entry.data === "object") {
      const data = entry.data as Record<string, unknown>;
      return binding.type === "tool.result_committed" ? data["result"] : data["input"];
    }
    if (entry.type === "message" && entry.message.role === "assistant") {
      if (!calls?.arguments.has(invocation.toolCallId)) throw inconsistent("调用输入块缺失。");
      return calls.arguments.get(invocation.toolCallId);
    }
    if (entry.type === "message" && entry.message.role === "toolResult") return entry.message;
    throw inconsistent("调用正文类型无效。");
  }
}

type CursorScope = Pick<z.infer<typeof cursorSchema>, "sessionId" | "runId" | "parent">;

function decodeCursor(scope: CursorScope, cursor: string | undefined) {
  if (cursor === undefined) return null;
  try {
    if (cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error("Invalid cursor");
    const parsed = cursorSchema.parse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown,
    );
    if (
      parsed.sessionId !== scope.sessionId ||
      parsed.runId !== scope.runId ||
      parsed.parent !== scope.parent
    )
      throw new Error("Cursor scope mismatch");
    return parsed;
  } catch {
    throw new ApiServiceError("RUN_CURSOR_INVALID", "分页游标无效或查询范围已变化。");
  }
}

function nextCursor(
  scope: CursorScope,
  rows: readonly (RunSummary | ToolInvocationSummary)[],
  more: boolean,
): string | null {
  const last = rows.at(-1);
  return more && last
    ? Buffer.from(
        JSON.stringify({
          version: 1,
          ...scope,
          createdAt: Date.parse(last.createdAt),
          id: last.id,
        }),
      ).toString("base64url")
    : null;
}

function checkedLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new ApiServiceError("INVALID_REQUEST", "列表分页大小必须为 1–100。");
  return limit;
}
