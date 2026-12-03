import { randomUUID } from "node:crypto";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { AgentToolCallOutcome } from "@earendil-works/pi-agent-core";
import {
  TASK_GROUP_STATE_ENTRY_TYPE,
  readTaskGroupRequestSchema,
  writeTaskGroupRequestSchema,
  piJsonValueSchema,
  taskGroupStateEntrySchema,
  type SessionTaskGroup,
  type TaskGroupStateEntry,
  type RunSummary,
} from "@meerkat/protocol";
import { createTodoReadTool, createTodoWriteTool } from "@meerkat/agent-tools";
import {
  textToolResult,
  type AgentToolExecutionContext,
  type ToolResultMaterial,
} from "@meerkat/tool-execution";

import { ApiServiceError } from "../../server/errors.js";
import { batchSessionAppends } from "../history/append-observer.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import type { SessionToolLifecycle } from "../tools/tool-lifecycle.js";

interface TaskExecutionIdentity {
  runId: string;
  token: object;
  aborted: boolean;
}
interface PendingWrite {
  token: object;
  expected: readonly { groupId: string; revision: number | null }[];
  states: readonly TaskGroupStateEntry[];
  activeGroup: { groupId: string; revision: number } | null | undefined;
}

/** 将任务写入意图绑定实际工具调用，在成功结果的原生追加边界内原子提交。 */
export class SessionTaskRuntime {
  private readonly pending = new Map<string, PendingWrite>();
  private readonly rejectedResults = new Map<string, ToolResultMaterial>();

  public constructor(
    private readonly manager: () => SessionManager,
    private readonly storage: SessionRuntimeStorage,
    private readonly identity: (toolCallId: string) => TaskExecutionIdentity,
  ) {}

  /** Host 注入持久化执行器；读操作只查询任务表，写操作不接受旧匿名列表。 */
  public createTools() {
    return {
      todowrite: createTodoWriteTool((input, context) => this.prepare(input, context)),
      todoread: createTodoReadTool((input, context) => {
        context.abortSignal?.throwIfAborted();
        this.identity(context.toolCallId);
        const request = readTaskGroupRequestSchema.parse(input);
        const result =
          request.groupId === null
            ? this.storage.taskGroups.page(this.sessionId, request.cursor ?? undefined)
            : { taskGroup: this.requireGroup(request.groupId) };
        return textToolResult(JSON.stringify(result), result);
      }),
    };
  }

  /** 装饰根工具结果；外层 append observer 将状态事实和原生结果一并持久化。 */
  public decorateRootResults(): void {
    const manager = this.manager();
    const append = manager.appendMessage.bind(manager);
    manager.appendMessage = (message) => {
      if (message.role !== "toolResult" || !this.pending.has(message.toolCallId))
        return append(message);
      return this.withResult(message.toolCallId, message, (result) => {
        message.content = result.content;
        message.details = piJsonValueSchema.parse(result.details ?? null);
        message.isError = result.isError;
        return append(message);
      });
    };
  }

  /**
   * 在根或子调用结果提交前校验版本及当前操作，错误结果不产生任务状态。
   * @param append 接受最终结果并同步追加的回调；基础设施失败继续由 Host 封锁。
   */
  public withResult<T>(
    toolCallId: string,
    result: ToolResultMaterial,
    append: (result: ToolResultMaterial) => T,
  ): T {
    const pending = this.pending.get(toolCallId);
    if (!pending) return append(result);
    this.pending.delete(toolCallId);
    if (result.isError) return append(result);
    try {
      const current = this.identity(toolCallId);
      if (current.aborted || current.token !== pending.token)
        throw new ApiServiceError("TASK_GROUP_CONFLICT", "任务执行已停止或被替换。");
      for (const expected of pending.expected) {
        const actual = this.storage.taskGroups.get(this.sessionId, expected.groupId);
        if ((actual?.revision ?? null) !== expected.revision) throw conflict();
      }
      if (pending.activeGroup !== undefined) {
        const group = this.storage.taskGroups.current(this.sessionId);
        const active = group?.status === "active" ? group : null;
        if (
          (active?.groupId ?? null) !== (pending.activeGroup?.groupId ?? null) ||
          (active?.revision ?? null) !== (pending.activeGroup?.revision ?? null)
        )
          throw conflict();
      }
    } catch (error) {
      if (!(error instanceof ApiServiceError)) throw error;
      const rejected: ToolResultMaterial = {
        content: [{ type: "text", text: error.message }],
        details: { code: error.code },
        isError: true,
      };
      this.rejectedResults.set(toolCallId, rejected);
      return append(rejected);
    }
    return batchSessionAppends(this.manager(), () => {
      for (const state of pending.states)
        this.manager().appendCustomEntry(TASK_GROUP_STATE_ENTRY_TYPE, state);
      return append(result);
    });
  }

  /** 脚本拿到子调用结果前，同步提交边界拒绝的状态，避免返回虚假的成功列表。 */
  public normalizeChildOutcome(value: unknown): unknown {
    if (!value || typeof value !== "object" || !("toolCall" in value)) return value;
    const outcome = value as AgentToolCallOutcome;
    const rejected = this.rejectedResults.get(outcome.toolCall.id);
    if (!rejected) return value;
    this.rejectedResults.delete(outcome.toolCall.id);
    return {
      ...outcome,
      result: { ...outcome.result, content: rejected.content, details: rejected.details },
      isError: true,
    };
  }

  /** 操作结束或替换后丢弃未提交意图，不从返回 details 补写状态。 */
  public reset(): void {
    this.pending.clear();
    this.rejectedResults.clear();
  }

  private prepare(input: unknown, context: AgentToolExecutionContext) {
    context.abortSignal?.throwIfAborted();
    const identity = this.identity(context.toolCallId);
    if (identity.aborted) throw new ApiServiceError("TASK_GROUP_CONFLICT", "任务执行已停止。");
    const request = writeTaskGroupRequestSchema.parse(input);
    const existing = request.groupId === null ? null : this.requireGroup(request.groupId);
    if (existing && existing.revision !== request.expectedRevision) throw conflict();
    if (existing && (existing.status === "completed" || existing.status === "cancelled"))
      throw new ApiServiceError(
        "TASK_GROUP_CONFLICT",
        "已结束的任务组不能恢复，请为新目标创建任务组。",
      );
    if (this.pending.has(context.toolCallId)) throw conflict();
    // 更新未提供标题时沿用已有标题；schema 已保证新建必填，此处兼做类型收窄。
    const title = request.title ?? existing?.title;
    if (!title) throw new ApiServiceError("INVALID_REQUEST", "创建任务组必须提供标题。");
    const now = new Date().toISOString();
    const unfinished = request.todos.some(
      (todo) => todo.status === "pending" || todo.status === "in_progress",
    );
    const status =
      request.status === "cancelled"
        ? "cancelled"
        : unfinished
          ? request.status
          : request.todos.every((todo) => todo.status === "cancelled")
            ? "cancelled"
            : "completed";
    const group: SessionTaskGroup = {
      groupId: existing?.groupId ?? randomUUID().replaceAll("-", ""),
      sessionId: this.sessionId,
      title,
      status,
      todos: request.todos,
      lastRunId: identity.runId,
      revision: (existing?.revision ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const states: TaskGroupStateEntry[] = [];
    const expected = [{ groupId: group.groupId, revision: existing?.revision ?? null }];
    const current = this.storage.taskGroups.current(this.sessionId);
    if (
      group.status === "active" &&
      current?.status === "active" &&
      current.groupId !== group.groupId
    ) {
      const previous = taskGroupStateEntrySchema.shape.group.strip().parse(current);
      states.push({
        version: 1,
        reason: "switched",
        group: { ...previous, status: "paused", revision: previous.revision + 1, updatedAt: now },
      });
      expected.push({ groupId: current.groupId, revision: current.revision });
    }
    const snapshot = taskGroupStateEntrySchema.shape.group.strip().parse(group);
    states.push({ version: 1, reason: "write", group: snapshot });
    this.pending.set(context.toolCallId, {
      token: identity.token,
      expected,
      states,
      activeGroup:
        group.status === "active"
          ? current?.status === "active"
            ? { groupId: current.groupId, revision: current.revision }
            : null
          : undefined,
    });
    return textToolResult(JSON.stringify({ taskGroup: group }), { taskGroup: group });
  }

  private requireGroup(groupId: string): SessionTaskGroup {
    const group = this.storage.taskGroups.get(this.sessionId, groupId);
    if (!group) throw new ApiServiceError("TASK_GROUP_NOT_FOUND", "当前会话中不存在该任务组。");
    return group;
  }
  private get sessionId(): string {
    return this.manager().getSessionId();
  }
}

/** 组合当前 Host 操作和实际调用身份；Run 重开也不能接受旧操作的回调。 */
export function createSessionTaskRuntime(
  manager: () => SessionManager,
  storage: SessionRuntimeStorage,
  tools: SessionToolLifecycle,
  current: () => { token: object | undefined; run: RunSummary | null },
): SessionTaskRuntime {
  return new SessionTaskRuntime(manager, storage, (toolCallId) => {
    // describe 会校验调用所属的当前异步 Host 操作，不能用重开的相同 Run 绕过。
    const call = tools.describe(toolCallId);
    const { token, run } = current();
    if (!token || !run || call.runId !== run.id || call.status !== "running")
      throw new ApiServiceError("TASK_GROUP_CONFLICT", "任务调用已经结束或失去执行资格。");
    return {
      runId: run.id,
      token,
      aborted: !["pending", "running", "waiting_approval", "waiting_input"].includes(run.status),
    };
  });
}

function conflict(): ApiServiceError {
  return new ApiServiceError(
    "TASK_GROUP_CONFLICT",
    "任务组已变化，请用 todoread 读取最新版本后再更新。",
  );
}
