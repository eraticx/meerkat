import type {
  AgentSession,
  AgentSessionEvent,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { SessionBusyError } from "../errors.js";
import { ResponseOperation } from "../execution/response-operation.js";
import { TraceCollector } from "../telemetry/trace-collector.js";
import type { TelemetryService } from "../../telemetry/service.js";
import { ModelCallMonitor } from "../telemetry/model-call-monitor.js";
import type { SessionRunLifecycle } from "../execution/run-lifecycle.js";

export type ExclusiveOperation = "prompt" | "continue" | "compact" | "fork" | "mutation" | "delete";

/** Host 独享的操作依赖；事件回调只能记录状态，不能等待操作自身。 */
interface HostOperationOptions {
  runs: SessionRunLifecycle;
  session: () => AgentSession;
  traces: TelemetryService;
  invalidError: () => Error | null;
  recoverTools: () => void;
  /** 收尾完成后通知 Host，并提供 Pi 或用户请求的取消状态。 */
  onSettled: (reconcile: boolean, wasResponse: boolean, aborted: boolean) => void;
}

/** 持有互斥直到 Pi settle、工具终结和停止决定写入完成，并统一结束 Trace。 */
export class HostOperation {
  public kind: ExclusiveOperation | null = null;
  public trace: TraceCollector | null = null;
  public response: ResponseOperation | null = null;
  private modelCalls: ModelCallMonitor | null = null;

  public constructor(private readonly options: HostOperationOptions) {}

  /** 为当前会话模型流挂接逐次调用计时；辅助请求不参与统计，返回函数恢复原模型流。 */
  public observeModelCalls(): () => void {
    const session = this.options.session();
    const streamFunction = session.agent.streamFunction;
    session.agent.streamFunction = (model, context, options) => {
      if (options?.sessionId === session.sessionId) {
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
    return this.modelCalls?.accept(event);
  }

  /** 在 Pi 追加成功后补齐仍未结束 Span 的 Entry 关联。 */
  public appended(entry: SessionEntry): void {
    this.trace?.appended(entry);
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
    if (this.kind || !session.isIdle) throw new SessionBusyError();
    const invalid = this.options.invalidError();
    if (invalid) throw invalid;
    const response = kind === "prompt" || kind === "continue" ? new ResponseOperation() : null;
    if (response) this.options.runs.begin(response);
    this.kind = kind;
    this.response = response;
    this.modelCalls = response ? new ModelCallMonitor() : null;
    this.trace = new TraceCollector(
      this.options.traces,
      () => this.options.session().sessionManager,
      kind,
      session.sessionId,
    );
    try {
      let result: T;
      let failure: unknown;
      try {
        result = await (response
          ? this.options.runs.inputs.withOperation(response, () =>
              this.trace ? this.trace.run(task) : task(),
            )
          : this.trace.run(task));
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        if (response && !this.options.invalidError()) {
          this.options.runs.inputs.withOperation(response, () => {
            if (response.accepted) this.options.recoverTools();
            this.options.runs.finish(response, failure);
          });
        }
      }
      const error = this.options.invalidError();
      if (error) throw error;
      this.trace.finish(
        response?.abortRequested ? "interrupted" : response?.failed() ? "error" : "completed",
      );
      return result;
    } catch (error) {
      this.trace.finish(response?.abortRequested ? "interrupted" : "error");
      throw error;
    } finally {
      this.trace = null;
      this.kind = null;
      this.response = null;
      this.modelCalls = null;
      this.settle(response, reconcile);
    }
  }

  private settle(response: ResponseOperation | null, reconcile: boolean): void {
    let failure: unknown;
    try {
      if (!this.options.invalidError())
        this.options.onSettled(
          reconcile,
          response !== null,
          response?.abortRequested === true || response?.settledEvent?.aborted === true,
        );
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      response?.finish(this.options.invalidError() ?? failure);
    }
  }
}
