import type { Api, Model } from "@earendil-works/pi-ai";
import type {
  AgentSessionEvent,
  SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { Agent } from "@earendil-works/pi-agent-core";
import type { ToolResultMaterial } from "@meerkat/tool-execution";
import {
  CONTINUATION_ENTRY_TYPE,
  continuationDetailsSchema,
  type RunSummary,
  type RunHandle,
  type SessionRuntimeEvent,
  type StreamPreview,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import type { SessionContentRepository } from "../runtime/content-repository.js";
import type { ResponseOperation } from "./response-operation.js";
import type { RuntimeTransaction } from "../runtime/runtime-transaction.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import { inconsistent } from "../runtime/runtime-sql.js";
import { checkPendingEntryBudget, isRunInput, RunInputContext } from "./run-input-context.js";
import { RuntimeStreamBuffer, type RuntimeStreamBudget } from "../runtime/runtime-stream-buffer.js";
import { RunControl, type ActiveRunOperation } from "./run-control.js";
import { eventFailureStage, type RunFailureStage } from "./run-failure.js";
import { SessionToolLifecycle } from "../tools/tool-lifecycle.js";
import { RunEventPublisher } from "./run-event-publisher.js";
import { RunActivity } from "./run-activity.js";
import { recordRunMessage } from "./run-message-events.js";

interface RunLifecycleOptions {
  readonly manager: () => SessionManager;
  readonly content: SessionContentRepository;
  readonly budget: RuntimeStreamBudget;
  readonly nativeCommitted: (entries: readonly SessionEntry[]) => void;
  readonly failure: (error: unknown, stage: RunFailureStage) => void;
}

/** Owns one Host's accepted Run, exact input provenance and durable model boundaries. */
export class SessionRunLifecycle {
  public readonly inputs = new RunInputContext();
  public readonly tools: SessionToolLifecycle;
  private readonly storage: SessionRuntimeStorage;
  private readonly control: RunControl;
  private readonly sessionId: string;
  private operation: ActiveRunOperation | null = null;
  private readonly pending: SessionEntry[] = [];
  private readonly stream: RuntimeStreamBuffer;
  private readonly offsets = new Map<string, number>();
  private readonly publisher = new RunEventPublisher();
  private readonly activity = new RunActivity();
  private invalid = false;
  private recoveryRunId: string | null = null;

  public constructor(private readonly options: RunLifecycleOptions) {
    this.sessionId = options.manager().getSessionId();
    this.storage = options.content.runtime;
    this.control = new RunControl(options.manager, this.storage);
    this.tools = new SessionToolLifecycle({
      manager: options.manager,
      storage: this.storage,
      runId: () => {
        if (this.recoveryRunId) return this.recoveryRunId;
        const operation = this.requireOwned();
        if (!operation.runId) throw inconsistent("工具缺少已接受的 Run。");
        return operation.runId;
      },
      guard: (action) => this.guard(action, "tool_execution"),
      write: (action) => {
        const commit = this.writeTools(action);
        this.publish(commit.events);
        return commit;
      },
      waitForChild: (id, action) =>
        this.activity.waitForChild(id, action, () => {
          const update = () => this.publish(this.writeTools(() => undefined).events);
          if (!this.invalid) this.guard(update, "tool_execution");
        }),
    });
    this.stream = new RuntimeStreamBuffer(this.storage, options.budget, {
      preview: (preview) => {
        this.storage.changes.preview(preview);
      },
      committed: (events) => this.publish(events),
      failure: (error) => this.fence(error, "stream_persistence"),
    });
  }

  public get currentRun(): RunSummary | null {
    const runId = this.operationRunId;
    return runId ? this.storage.getRun(this.sessionId, runId) : null;
  }

  /** The current operation's committed identity, without a diagnostic database read. */
  public get operationRunId(): string | null {
    return this.operation?.runId ?? null;
  }

  /** Reads an already committed Run; inherited fork inputs may have no local Run. */
  public getHandle(runId: string): RunHandle | null {
    const run = this.storage.getRun(this.sessionId, runId);
    return run ? { id: run.id, sessionId: run.sessionId, status: run.status } : null;
  }

  /** Captures the accepted operation's durable identity before later follow-ups can change it. */
  public handle(): RunHandle {
    const runId = this.operation?.runId;
    const run = runId ? this.getHandle(runId) : null;
    if (!run) throw inconsistent("接受回执缺少已提交的 Run。");
    return run;
  }

  /** Prevents idle unloading while an operation, staged body, recovery or text tail still has an owner. */
  public get hasPendingWork(): boolean {
    return (
      this.operation !== null ||
      this.recoveryRunId !== null ||
      this.pending.length > 0 ||
      this.stream.hasPendingWork
    );
  }
  /** Begins a response operation; unfinished facts from a previous process require recovery first. */
  public begin(token: ResponseOperation): void {
    if (this.invalid) throw inconsistent("会话运行时已失效。");
    if (this.operation || this.storage.getActiveRun(this.sessionId))
      throw new ApiServiceError("SESSION_BUSY", "会话仍有未结束的 Run。");
    this.operation = {
      token,
      runId: null,
      responseKey: null,
      lastResponseKey: null,
      lastStopReason: null,
      inputConsumed: false,
    };
    this.activity.clear();
  }

  /** Only an idle or pre-acceptance operation without pending writes can change its runtime Manager. */
  public get canRebind(): boolean {
    return !this.pending.length && !this.operation?.runId && !this.recoveryRunId;
  }

  /** Associates public Agent queue messages with this Host without persisting queued-only inputs. */
  public bind(agent: Agent): () => void {
    return this.inputs.bind(agent);
  }

  /** Stages pre-input Entries, then commits the original input, Run and uploaded references together. */
  public append(entries: readonly SessionEntry[]): readonly SessionEntry[] {
    return this.guard(() => {
      if (this.recoveryRunId) {
        const runId = this.recoveryRunId;
        const commit = this.options.content.append(
          this.sessionId,
          entries,
          (transaction, appends) => {
            for (const append of appends)
              transaction.appendEntry(this.sessionId, runId, append.captured);
            for (const { entry } of appends) {
              if (entry.type === "message" || entry.type === "custom_message")
                transaction.emit(this.scope(runId), {
                  type: "message.committed",
                  data: { version: 1, entryId: entry.id, responseKey: null },
                });
              this.tools.capture(transaction, runId, entry);
            }
            this.control.captureStopEnd(transaction, entries);
          },
        );
        this.publish(commit.events);
        return entries;
      }
      const operation = this.operation;
      if (this.inputs.operation && this.inputs.operation !== operation?.token)
        throw inconsistent("旧操作不能继续追加原生记录。");
      if (!operation || this.inputs.operation !== operation.token) {
        if (
          (operation || this.inputs.operation) &&
          entries.some(
            (entry) =>
              entry.type === "message" &&
              ["user", "assistant", "toolResult"].includes(entry.message.role),
          )
        )
          throw inconsistent("旧操作不能向当前问答追加消息。");
        if (operation && this.pending.length) {
          checkPendingEntryBudget([...this.pending, ...entries]);
          this.pending.push(...entries);
          return [];
        }
        const commit = this.options.content.append(this.sessionId, entries);
        this.publish(commit.events);
        return entries;
      }
      // 独立模型设置不依赖输入接受；提交后即使发送失败也保留新路径。
      if (
        !operation.runId &&
        !this.options.content.hasReplacement(this.sessionId) &&
        this.pending.length === 0 &&
        entries.every((entry) => ["model_change", "thinking_level_change"].includes(entry.type))
      ) {
        const commit = this.options.content.append(this.sessionId, entries);
        this.publish(commit.events);
        return entries;
      }
      const next = { ...operation };
      const boundary = entries.find(isRunInput);
      if (boundary && operation.token.abortRequested)
        throw inconsistent("停止后的操作不能再接受输入。");
      const combined = [...this.pending, ...entries];
      checkPendingEntryBudget(combined);
      if (!next.runId && !boundary) {
        if (
          entries.some(
            (entry) =>
              entry.type === "message" && ["assistant", "toolResult"].includes(entry.message.role),
          )
        )
          throw inconsistent("模型或工具正文缺少已接受的原始输入。");
        this.pending.push(...entries);
        return [];
      }
      if (
        boundary ||
        entries.some((entry) => entry.type === "message" && entry.message.role === "assistant")
      )
        this.stream.flush();
      const input =
        boundary?.type === "message"
          ? this.inputs.consume(this.options.manager(), boundary, !next.inputConsumed)
          : undefined;
      const continuation =
        boundary?.type === "custom_message" && boundary.customType === CONTINUATION_ENTRY_TYPE
          ? continuationDetailsSchema.parse(boundary.details)
          : null;
      const continuationInput = continuation
        ? this.control.continuationInput(continuation.rootEntryId)
        : null;
      const commit = this.options.content.append(
        this.sessionId,
        combined,
        (transaction, appends) => {
          if (boundary && !next.runId)
            this.options.content.commitReplacement(this.sessionId, transaction);
          if (boundary && !continuation && (input?.mode !== "steer" || next.runId === null)) {
            if (next.runId) this.control.finishInTransaction(transaction, next);
            next.runId = boundary.id;
            next.lastStopReason = null;
            next.responseKey = null;
            next.lastResponseKey = null;
          } else if (continuationInput) next.runId = continuationInput;
          if (!next.runId) throw inconsistent("追加批次缺少 Run 归属。");
          for (const append of appends)
            transaction.appendEntry(this.sessionId, next.runId, append.captured);
          if (boundary) {
            if (continuation) {
              const existing = this.storage.getRun(this.sessionId, next.runId);
              if (existing)
                transaction.reopenRun(
                  this.sessionId,
                  next.runId,
                  boundary.id,
                  continuation.targetEntryId,
                );
              else {
                transaction.createRun(this.sessionId, next.runId);
                transaction.emit(this.scope(next.runId), {
                  type: "run.created",
                  data: { version: 1, entryId: next.runId, registration: "historical" },
                });
                transaction.emit(this.scope(next.runId), {
                  type: "run.reopened",
                  data: {
                    version: 1,
                    entryId: boundary.id,
                    targetEntryId: continuation.targetEntryId,
                  },
                });
              }
            } else if (next.runId === boundary.id) {
              transaction.createRun(this.sessionId, next.runId);
              transaction.emit(this.scope(next.runId), {
                type: "run.created",
                data: { version: 1, entryId: boundary.id, registration: "new" },
              });
            }
            next.inputConsumed = true;
          }
          for (const append of appends) {
            recordRunMessage(transaction, this.sessionId, next, append.entry);
            this.tools.capture(transaction, next.runId, append.entry);
          }
          this.activity.reconcile(
            transaction,
            this.storage,
            this.sessionId,
            next.runId,
            next.responseKey !== null,
          );
          this.control.captureStopEnd(transaction, combined);
        },
      );
      this.pending.length = 0;
      this.operation = next;
      if (boundary && this.options.content.hasReplacement(this.sessionId)) {
        // The new Manager and its indexes were built without the replaced turn.
        this.options.content.finishReplacement(this.options.manager());
      }
      this.publish(commit.events);
      return combined;
    }, "entry_persistence");
  }

  /** Commits model start and running before the provider function is called. */
  public beforeModel(model: Model<Api>): void {
    this.guard(() => {
      const operation = this.requireOwned();
      if (!operation.runId || operation.token.abortRequested)
        throw inconsistent("模型分发没有有效 Run 或已停止。");
      this.stream.flush();
      const run = this.currentRun;
      if (!run || !["pending", "running"].includes(run.status))
        throw inconsistent("Run 当前不能分发模型。");
      const commit = this.storage.write((transaction) => {
        if (run.status === "pending")
          transaction.transitionRun(this.sessionId, run.id, "pending", "running");
        if (operation.responseKey)
          transaction.emit(this.scope(run.id), {
            type: "model.output_discarded",
            data: { version: 1, responseKey: operation.responseKey },
          });
        return transaction.emit(this.scope(run.id), {
          type: "model.request_started",
          data: { version: 1, provider: model.provider, modelId: model.id },
        });
      });
      operation.responseKey = commit.value.id;
      operation.lastResponseKey = commit.value.id;
      this.offsets.clear();
      this.publish(commit.events);
    }, "model_dispatch");
  }

  /** Visible text is previewed immediately and merged for 1s commits; tool argument deltas are excluded. */
  public acceptEvent(event: AgentSessionEvent): void {
    const operation = this.operation;
    if (!operation || this.inputs.operation !== operation.token || this.invalid) return;
    this.guard(() => {
      if (event.type === "message_update" && operation.runId && operation.responseKey) {
        const delta = event.assistantMessageEvent;
        if (delta.type !== "text_delta" && delta.type !== "thinking_delta") return;
        const type = delta.type === "text_delta" ? "model.text_delta" : "model.reasoning_delta";
        const key = `${type}:${delta.contentIndex}`;
        const startOffset = this.offsets.get(key) ?? 0;
        this.stream.append({
          sessionId: this.sessionId,
          runId: operation.runId,
          type,
          data: {
            version: 1,
            responseKey: operation.responseKey,
            contentIndex: delta.contentIndex,
            startOffset,
            endOffset: startOffset + delta.delta.length,
            delta: delta.delta,
          },
        });
        this.offsets.set(key, startOffset + delta.delta.length);
      } else if (
        event.type === "auto_retry_start" &&
        operation.runId &&
        operation.lastResponseKey
      ) {
        const runId = operation.runId;
        const responseKey = operation.lastResponseKey;
        this.publish(
          this.storage.write((transaction) =>
            transaction.emit(this.scope(runId), {
              type: "model.retry",
              data: { version: 1, responseKey, attempt: event.attempt },
            }),
          ).events,
        );
      }
    }, eventFailureStage(event));
  }

  /** Persists cancellation before the Host signals Pi or cancels in-memory dialogs. */
  public cancel(token: ResponseOperation): void {
    this.guard(() => {
      const operation = this.operation;
      if (operation?.token !== token) throw inconsistent("停止目标不属于当前操作。");
      const run = this.currentRun;
      if (
        run &&
        !["cancelling", "completed", "failed", "cancelled", "interrupted"].includes(run.status)
      )
        this.publish(
          this.storage.write((transaction) =>
            transaction.transitionRun(
              this.sessionId,
              run.id,
              run.status,
              "cancelling",
              "USER_CANCELLED",
            ),
          ).events,
        );
    }, "run_control");
  }

  /** Settles the question only after Pi, tools, callbacks and stop-marker appends have all exited. */
  public finish(token: ResponseOperation, error?: unknown): void {
    this.guard(() => {
      const operation = this.operation;
      if (operation?.token !== token) throw inconsistent("结束目标不属于当前操作。");
      this.stream.flush();
      if (this.pending.length) this.flushPrepared();
      if (operation.runId) {
        const commit = this.control.finish(operation, error);
        if (commit) this.publish(commit.events);
      }
      if (operation.responseKey) this.stream.finishResponse(operation.responseKey);
      this.operation = null;
      this.offsets.clear();
      this.activity.clear();
    }, "run_finalization");
  }

  /** A handled command may persist settings but must not return success with uncommitted Entries. */
  public flushPrepared(): void {
    if (!this.pending.length) return;
    if (this.options.content.hasReplacement(this.sessionId)) {
      this.pending.length = 0;
      return;
    }
    const entries = [...this.pending];
    const commit = this.options.content.append(this.sessionId, entries);
    this.pending.length = 0;
    this.publish(commit.events);
    this.options.nativeCommitted(entries);
  }

  /** Repairs only the accepted Run's indexed calls after the current Pi execution has drained. */
  public recoverTools(appendChild: (identity: object, result: ToolResultMaterial) => void): void {
    if (!this.operation?.runId) return;
    this.guard(() => {
      this.requireOwned();
      this.stream.flush();
      this.tools.recover(appendChild);
    }, "tool_recovery");
  }

  /** Closes orphaned calls, commits optional product recovery, then ends the Run without restoring execution rights. */
  public recoverInterrupted(
    appendChild: (identity: object, result: ToolResultMaterial) => void,
    beforeComplete?: (run: RunSummary) => void,
  ): void {
    this.guard(() => {
      const run = this.storage.getActiveRun(this.sessionId);
      if (!run) return;
      if (this.operation) throw inconsistent("活动执行期间不能进行启动恢复。");
      this.recoveryRunId = run.id;
      try {
        this.tools.restore(run.id);
        this.tools.recover(appendChild, "BACKEND_RESTARTED");
        beforeComplete?.(run);
        const completion = this.control.finishRecovery(run);
        if (completion) this.publish(completion.events);
      } finally {
        this.recoveryRunId = null;
      }
    });
  }

  /** Hooks for replay transports; subscribers own queue limits and remove themselves on close. */
  public subscribeEvents(listener: (events: readonly SessionRuntimeEvent[]) => void): () => void {
    return this.publisher.onEvents(listener);
  }
  /** Returns only the current uncommitted preview tail; it grants no execution or continuation rights. */
  public snapshotPreviews(): StreamPreview[] {
    return this.invalid ? [] : this.stream.snapshotPreviews();
  }

  /** Disposes timers only after the Host has drained execution and accepted writes. */
  public dispose(): void {
    this.stream.dispose();
    this.inputs.dispose();
    this.publisher.clear();
    this.activity.clear();
  }

  private writeTools<T>(action: (transaction: RuntimeTransaction) => T) {
    return this.storage.write((transaction) => {
      const value = action(transaction);
      const runId = this.operation?.runId;
      if (runId && !this.recoveryRunId)
        this.activity.reconcile(
          transaction,
          this.storage,
          this.sessionId,
          runId,
          this.operation?.responseKey != null,
        );
      return value;
    });
  }

  private scope(runId: string) {
    return { sessionId: this.sessionId, runId, toolInvocationId: null };
  }
  private requireOwned(): ActiveRunOperation {
    if (!this.operation || this.inputs.operation !== this.operation.token)
      throw inconsistent("异步回调不属于当前 Host 操作。");
    return this.operation;
  }
  private publish(events: readonly SessionRuntimeEvent[]): void {
    for (const event of events)
      if (event.type === "model.request_finished" || event.type === "model.output_discarded")
        this.stream.finishResponse(event.data.responseKey);
    this.publisher.publish(events);
  }
  private fence(error: unknown, stage: RunFailureStage): void {
    if (this.invalid) return;
    this.invalid = true;
    this.options.failure(error, stage);
  }
  private guard<T>(action: () => T, stage: RunFailureStage = "runtime_event"): T {
    if (this.invalid) throw inconsistent("会话运行时已失效。");
    try {
      return action();
    } catch (error) {
      this.fence(error, stage);
      throw error;
    }
  }
}
