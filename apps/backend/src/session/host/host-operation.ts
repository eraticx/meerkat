import type {
  AgentSession,
  AgentSessionEvent,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { RunHandle } from "@meerkat/protocol";
import { SessionBusyError } from "../errors.js";
import { ResponseOperation } from "../execution/response-operation.js";
import { TraceCollector } from "../telemetry/trace-collector.js";
import type { TelemetryService } from "../../telemetry/service.js";
import { ModelCallMonitor } from "../telemetry/model-call-monitor.js";
import type { RunFailureStage } from "../execution/run-failure.js";
import {
  reportRunFailure,
  reportRunFailures,
  type ObservedRunFailure,
  type RunLogContext,
  type RunLogStage,
} from "../execution/run-diagnostics.js";
import type { SessionRunLifecycle } from "../execution/run-lifecycle.js";

/** Captures the failure before invalidating the Host and aborting Pi. */
export function recordHostFailure(
  error: unknown,
  stage: RunFailureStage,
  operation: HostOperation | null,
  invalidate: () => void,
): void {
  operation?.recordFailure(error, stage);
  invalidate();
}

export type ExclusiveOperation = "prompt" | "continue" | "compact" | "fork" | "mutation" | "delete";

/** Host 独享的操作依赖；事件回调只能记录状态，不能等待操作自身。 */
interface HostOperationOptions {
  runs: SessionRunLifecycle;
  session: () => AgentSession;
  traces: TelemetryService;
  invalidError: () => Error | null;
  recoverTools: () => void;
  /** 操作持锁和释放都可能改变忙闲状态，包括没有 Run 事件的操作。 */
  onBusyChange: () => void;
  /** 收尾完成后通知 Host，并提供 Pi 或用户请求的取消状态。 */
  onSettled: (reconcile: boolean, wasResponse: boolean, aborted: boolean) => void;
}

/** 持有互斥直到 Pi settle、工具终结和停止决定写入完成，并统一结束 Trace。 */
export class HostOperation {
  public kind: ExclusiveOperation | null = null;
  public trace: TraceCollector | null = null;
  public response: ResponseOperation | null = null;
  private modelCalls: ModelCallMonitor | null = null;
  private failureStage: RunFailureStage = "runtime_event";
  private firstFailure: ObservedRunFailure | null = null;
  private readonly cleanupFailures: ObservedRunFailure[] = [];

  private changingWorkspace = false;

  public constructor(private readonly options: HostOperationOptions) {}

  /** 切换目录时，消息入队和重建入口也需要检查这把锁。 */
  public get workspaceChangePending(): boolean {
    return this.changingWorkspace;
  }

  /** 普通操作、目录变更和 Pi 内部工作都占用当前会话；运行时重建由 Host 另行检查。 */
  public get isBusy(): boolean {
    return this.changingWorkspace || this.kind !== null || !this.options.session().isIdle;
  }

  /** Host 确认队列为空后执行保存，成功或抛错都释放保护并通知概览。 */
  public async protectWorkspaceChange<T>(action: () => Promise<T>): Promise<T> {
    if (this.isBusy) throw new SessionBusyError();
    this.changingWorkspace = true;
    try {
      this.options.onBusyChange();
      return await action();
    } finally {
      this.changingWorkspace = false;
      this.options.onBusyChange();
    }
  }

  /** 为当前会话模型流挂接逐次调用计时；辅助请求不参与统计，返回函数恢复原模型流。 */
  public observeModelCalls(): () => void {
    const session = this.options.session();
    const streamFunction = session.agent.streamFunction;
    session.agent.streamFunction = (model, context, options) => {
      if (options?.sessionId === session.sessionId) {
        this.failureStage = "model_dispatch";
        this.options.runs.beforeModel(model);
        this.modelCalls?.start();
        if (this.trace)
          return this.trace.runModelCall(() => streamFunction(model, context, options));
      }
      return streamFunction(model, context, options);
    };
    return () => {
      session.agent.streamFunction = streamFunction;
    };
  }

  /** 将模型流计时交给 Trace，统计随观测开关和保留期变化。 */
  public observeModelEvent(event: AgentSessionEvent) {
    if (event.type === "message_update") this.failureStage = "model_output";
    else if (event.type === "message_end" && event.message.role === "assistant")
      this.failureStage = "entry_persistence";
    else if (
      event.type === "tool_execution_start" ||
      event.type === "tool_execution_update" ||
      event.type === "tool_execution_end"
    )
      this.failureStage = "tool_execution";
    return this.modelCalls?.accept(event);
  }

  /** 在 Pi 追加成功后补齐仍未结束 Span 的 Entry 关联。 */
  public appended(entry: SessionEntry): void {
    this.trace?.appended(entry);
    const runId = this.options.runs.operationRunId;
    if (runId) this.trace?.setRunId(runId);
    if (entry.type === "message" && entry.message.role === "assistant")
      this.failureStage =
        entry.message.stopReason === "toolUse" ? "tool_dispatch" : "runtime_event";
    else this.failureStage = "runtime_event";
  }

  /** Marks an already returned acceptance, not merely the observation of an appended Entry. */
  public publishReceipt(): void {
    if (this.response) this.response.receiptPublished = true;
  }

  /** Retains the first observed failure and forwards only the existing safe Trace projection. */
  public recordFailure(error: unknown, stage: RunFailureStage): void {
    if (this.firstFailure) return;
    this.failureStage = stage;
    const runId = this.options.runs.operationRunId;
    const cleanup = this.cleanupFailures.find((item) => Object.is(item.error, error));
    this.firstFailure = cleanup ?? { error, stage, runId };
    this.trace?.recordFailure(
      error,
      cleanup?.stage === "post_execution" ? "run_finalization" : stage,
      runId ?? undefined,
    );
  }

  /** Runs the existing post-execution hook even on failure, without replacing the original error. */
  public async withPostExecution(
    task: () => Promise<void>,
    after?: () => Promise<void>,
  ): Promise<void> {
    let failure: { error: unknown } | undefined;
    try {
      await task();
    } catch (error) {
      failure = { error };
      this.recordFailure(error, this.failureStage);
    }
    try {
      await after?.();
    } catch (error) {
      this.recordCleanup(error, "post_execution", this.options.runs.operationRunId);
      if (!failure) throw error;
    }
    if (failure) throw failure.error;
  }

  private recordCleanup(error: unknown, stage: RunLogStage, runId: string | null): void {
    if (
      (!this.firstFailure || !Object.is(this.firstFailure.error, error)) &&
      !this.cleanupFailures.some((item) => Object.is(item.error, error))
    )
      this.cleanupFailures.push({ error, stage, runId });
  }

  /** 只表示当前操作的用户停止意图，不从错误文案或历史回复推断。 */
  public get abortRequested(): boolean {
    return this.response?.abortRequested ?? false;
  }

  /** 立即调用 Pi 取消，同一操作的重复请求等待同一个持久化成功边界。 */
  public abort(): Promise<void> {
    const response = this.response;
    if (!response) return this.options.session().abort();
    if (response.abortPromise) return response.abortPromise;
    response.abortRequested = true;
    this.options.runs.cancel(response);
    const cancelled = this.options.session().abort();
    response.abortPromise = Promise.all([cancelled, response.done]).then(() => undefined);
    return response.abortPromise;
  }

  /** 拒绝重叠操作；任务抛错仍执行停止收尾，基础设施失败通过原 Promise 传播。 */
  public async run<T>(
    kind: ExclusiveOperation,
    task: () => Promise<T>,
    reconcile = true,
  ): Promise<T> {
    const session = this.options.session();
    if (this.isBusy) throw new SessionBusyError();
    const invalid = this.options.invalidError();
    if (invalid) throw invalid;
    const response = kind === "prompt" || kind === "continue" ? new ResponseOperation() : null;
    if (response) this.options.runs.begin(response);
    this.failureStage = "runtime_event";
    this.firstFailure = null;
    this.cleanupFailures.length = 0;
    this.kind = kind;
    this.options.onBusyChange();
    this.response = response;
    this.modelCalls = response ? new ModelCallMonitor() : null;
    this.trace = new TraceCollector(
      this.options.traces,
      () => this.options.session().sessionManager,
      kind,
      session.sessionId,
    );
    this.trace.setRunFinalization("not_applicable");
    let runId: string | null = null;
    let runStatus: RunHandle["status"] | null | undefined;
    let finalization: RunLogContext["finalization"] = "not_applicable";
    let hostRejected = false;
    try {
      let taskResult: { ok: true; value: T } | { ok: false; error: unknown };
      try {
        taskResult = {
          ok: true,
          value: await (response
            ? this.options.runs.inputs.withOperation(response, () =>
                this.trace ? this.trace.run(task) : task(),
              )
            : this.trace.run(task)),
        };
      } catch (error) {
        taskResult = { ok: false, error };
        this.recordFailure(error, this.failureStage);
      }
      if (response) {
        runId = this.options.runs.operationRunId;
        try {
          if (!this.options.invalidError()) {
            this.options.runs.inputs.withOperation(response, () => {
              if (response.accepted) {
                this.failureStage = "tool_recovery";
                this.options.recoverTools();
              }
              this.failureStage = "run_finalization";
              this.options.runs.finish(
                response,
                taskResult.ok ? undefined : (taskResult.error ?? new Error("Run task failed")),
              );
            });
          }
        } catch (error) {
          this.recordCleanup(error, this.failureStage, runId);
          throw taskResult.ok ? error : taskResult.error;
        } finally {
          runStatus = this.readRunStatus(runId);
          if (runId) this.trace.setRunId(runId);
          finalization =
            !runId && !response.accepted
              ? "not_applicable"
              : runStatus === null
                ? "failed"
                : runStatus &&
                    ["completed", "failed", "cancelled", "interrupted"].includes(runStatus)
                  ? "committed"
                  : "pending_recovery";
          this.trace.setRunFinalization(finalization);
        }
      }
      if (!taskResult.ok) throw taskResult.error;
      const error = this.options.invalidError();
      if (error) throw error;
      this.trace.finish(
        runStatus === "cancelled" ||
          runStatus === "interrupted" ||
          response?.abortRequested ||
          response?.settledEvent?.aborted
          ? "interrupted"
          : runStatus === "failed" || response?.failed()
            ? "error"
            : "completed",
      );
      return taskResult.value;
    } catch (error) {
      hostRejected = true;
      this.recordFailure(error, this.failureStage);
      this.trace.finish("error");
      throw error;
    } finally {
      const context = {
        sessionId: session.sessionId,
        operation: kind,
        runId,
        runStatus,
        finalization,
      };
      if (response?.receiptPublished)
        reportRunFailures(
          context,
          response,
          this.firstFailure,
          this.cleanupFailures.filter((item) => item !== this.firstFailure),
        );
      this.firstFailure = null;
      this.cleanupFailures.length = 0;
      this.trace = null;
      this.kind = null;
      this.options.onBusyChange();
      this.response = null;
      this.modelCalls = null;
      this.settle(response, reconcile, context, hostRejected);
    }
  }

  // null means a missing Run; undefined means the durable status could not be confirmed.
  private readRunStatus(runId: string | null): RunHandle["status"] | null | undefined {
    if (!runId) return undefined;
    try {
      return this.options.runs.getHandle(runId)?.status ?? null;
    } catch {
      return undefined;
    }
  }

  private settle(
    response: ResponseOperation | null,
    reconcile: boolean,
    context: RunLogContext,
    hostRejected: boolean,
  ): void {
    let failure: unknown;
    try {
      if (!this.options.invalidError())
        this.options.onSettled(
          reconcile,
          response !== null,
          response?.abortRequested === true || response?.settledEvent?.aborted === true,
        );
    } catch (error) {
      failure = error ?? new Error("Host settlement failed");
      if (response?.receiptPublished)
        reportRunFailure(context, { stage: "host_settlement", runId: context.runId, error }, true);
      if (!hostRejected) throw error;
    } finally {
      response?.finish(this.options.invalidError() ?? failure);
    }
  }
}
