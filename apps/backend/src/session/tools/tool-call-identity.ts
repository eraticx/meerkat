import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ToolCallIdentity } from "@meerkat/tool-execution";

interface DeclaredCalls {
  readonly messageId: string;
  readonly calls: ReadonlySet<string>;
}

const declaredCalls = new WeakMap<SessionManager, DeclaredCalls>();

/** Parses a newly committed Assistant once; failed/partial output never grants a dispatch identity. */
export function captureToolCallOrigins(manager: SessionManager, entry: SessionEntry): void {
  if (entry.type !== "message" || entry.message.role !== "assistant") return;
  declaredCalls.delete(manager);
  if (entry.message.stopReason === "error" || entry.message.stopReason === "aborted") return;
  const calls = new Set<string>();
  for (const block of entry.message.content) {
    if (block.type !== "toolCall") continue;
    if (!block.id || calls.has(block.id))
      throw new Error("完整 Assistant 的工具调用身份无效或重复。");
    calls.add(block.id);
  }
  if (calls.size) declaredCalls.set(manager, { messageId: entry.id, calls });
}

/** Returns only the active declared call's exact message identity; never searches historical messages. */
export function declaredToolCallMessageId(
  manager: SessionManager,
  toolCallId: string,
): string | undefined {
  const declared = declaredCalls.get(manager);
  return declared?.calls.has(toolCallId) ? declared.messageId : undefined;
}

function requireToolCallMessageId(manager: SessionManager, toolCallId: string): string {
  const id = declaredToolCallMessageId(manager, toolCallId);
  if (!id) throw new Error("工具调用缺少当前已提交 Assistant 的明确关联。");
  return id;
}

/** Session-scoped origins populated by Pi execution events before tool authorization/execution. */
export class SessionToolCalls {
  private readonly identities = new Map<string, ToolCallIdentity>();
  private readonly failures = new Map<string, Error>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly pending = new Map<string, { calls: Set<string>; finish?: () => void }>();

  public constructor(private readonly manager: SessionManager) {}

  /** Records a direct or nested call using Pi's explicit parent identity, never ID splitting. */
  public remember(toolCallId: string, parentToolCallId?: string): void {
    const parent = parentToolCallId ? this.resolve(parentToolCallId) : undefined;
    const messageId = parent?.messageId ?? requireToolCallMessageId(this.manager, toolCallId);
    const previous = this.identities.get(toolCallId);
    if (previous?.messageId === messageId && previous.parentToolCallId === parentToolCallId) return;
    this.identities.set(
      toolCallId,
      parent && parentToolCallId
        ? {
            messageId,
            parentToolCallId,
            rootToolCallId: parent.rootToolCallId ?? parentToolCallId,
          }
        : { messageId },
    );
    if (parentToolCallId) {
      const root = parent?.rootToolCallId ?? parentToolCallId;
      const pending = this.pending.get(root) ?? { calls: new Set<string>() };
      pending.calls.add(toolCallId);
      this.pending.set(root, pending);
    }
  }

  /** Marks the final nested-result event consumed, including failed persistence attempts. */
  public finish(toolCallId: string): void {
    const root = this.resolve(toolCallId).rootToolCallId;
    if (!root) return;
    const pending = this.pending.get(root);
    pending?.calls.delete(toolCallId);
    if (pending && pending.calls.size === 0) {
      this.pending.delete(root);
      pending.finish?.();
    }
  }

  /** Returns the recorded origin; only an exact model-issued call may be resolved without events. */
  public resolve(toolCallId: string): ToolCallIdentity {
    return (
      this.identities.get(toolCallId) ?? {
        messageId: requireToolCallMessageId(this.manager, toolCallId),
      }
    );
  }

  /** Runs one root script with cancellation on durable-result failure, even if Pi swallows hook errors. */
  public async run<T>(
    toolCallId: string,
    signal: AbortSignal | undefined,
    execute: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    this.controllers.set(toolCallId, controller);
    try {
      const result = await execute(
        signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      );
      await this.waitForChildren(toolCallId);
      this.throwIfFailed(toolCallId);
      return result;
    } catch (error) {
      controller.abort();
      await this.waitForChildren(toolCallId);
      this.throwIfFailed(toolCallId);
      throw error;
    } finally {
      this.controllers.delete(toolCallId);
    }
  }

  /** Latches a persistence failure and cancels the root sandbox and its pending nested calls. */
  public fail(toolCallId: string): void {
    const root = this.resolve(toolCallId).rootToolCallId ?? toolCallId;
    const error = new Error("子工具结果未能持久化，脚本已停止；已执行操作不得自动重放。");
    this.failures.set(root, error);
    this.controllers.get(root)?.abort(error);
  }

  /** Blocks further calls owned by a script whose durable-result boundary already failed. */
  public throwIfFailed(toolCallId: string): void {
    const root = this.resolve(toolCallId).rootToolCallId ?? toolCallId;
    const error = this.failures.get(root);
    if (error) throw error;
  }

  /**
   * 在子调用前后检查持久化失败，同时保留 Pi 的不可枚举属性和惰性 getter。
   * @param toolCallId - 当前工具调用标识，用于检查所属根脚本的失败状态。
   * @param context - Pi 执行上下文；没有可调用的 executeTool 时原样返回。
   * @param normalizeResult 可选的提交结果规范化；用于把状态提交冲突返回给脚本调用方。
   * @returns 仅包装 executeTool 的上下文；子调用错误和持久化失败继续抛出。
   */
  public guardContext(
    toolCallId: string,
    context: unknown,
    normalizeResult?: (result: unknown) => unknown,
  ): unknown {
    if (!context || typeof context !== "object" || !("executeTool" in context)) return context;
    const executeTool = context.executeTool;
    if (typeof executeTool !== "function") return context;
    return Object.defineProperties(
      {},
      {
        ...Object.getOwnPropertyDescriptors(context),
        executeTool: {
          value: async (...args: unknown[]) => {
            this.throwIfFailed(toolCallId);
            const result: unknown = await Reflect.apply(executeTool, context, args);
            this.throwIfFailed(toolCallId);
            return normalizeResult ? normalizeResult(result) : result;
          },
        },
      },
    );
  }

  /** Pi cancels unawaited calls without draining their host work; keep the root open until they settle. */
  private async waitForChildren(root: string): Promise<void> {
    const pending = this.pending.get(root);
    if (pending)
      await new Promise<void>((resolve) => {
        pending.finish = resolve;
      });
  }

  /** Releases turn-local identities after all tool work settles; durable origins live in executions. */
  public clear(): void {
    declaredCalls.delete(this.manager);
    this.identities.clear();
    this.failures.clear();
    this.controllers.clear();
    this.pending.clear();
  }
}
