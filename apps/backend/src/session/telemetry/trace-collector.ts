import type {
  AgentSessionEvent,
  SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { hrTime } from "@opentelemetry/core";
import type { TraceAttributes } from "@meerkat/protocol";
import type { TelemetryService, TelemetrySpanHandle } from "../../telemetry/service.js";
import type { RunFailureStage } from "../execution/run-failure.js";
import type { ModelCallMeasurement } from "./model-call-monitor.js";
import { modelRequestDiagnostics } from "../../model/request-diagnostics.js";
import { declaredToolCallMessageId } from "../tools/tool-call-identity.js";

/** 将真实 Pi 边界投影为 SDK Span；内容仅保留 Pi 引用，观测不参与执行控制。 */
export class TraceCollector {
  private readonly root: TelemetrySpanHandle;
  private agent: TelemetrySpanHandle | null = null;
  private model: TelemetrySpanHandle | null = null;
  private compaction: TelemetrySpanHandle | null = null;
  private linkedUser = false;
  private lastAssistantStopReason: string | null = null;
  private toolStartedSinceModel = false;
  private failureRecorded = false;
  private modelDiagnostics: TraceAttributes = {};
  private runId: string | null = null;
  private readonly tools = new Map<string, TelemetrySpanHandle>();
  private readonly toolEntries = new Map<string, string>();
  private readonly pendingModels = new Map<
    AssistantMessage,
    { span: TelemetrySpanHandle; time: [number, number] }
  >();
  private readonly attributes: TraceAttributes;

  public constructor(
    private readonly telemetry: TelemetryService,
    private readonly manager: () => SessionManager,
    private readonly operation: string,
    sessionId: string,
  ) {
    this.attributes = { "meerkat.session.id": sessionId, "meerkat.session.operation": operation };
    this.root = telemetry.startSpan(`session.${operation}`, {
      parent: null,
      attributes: this.attributes,
    });
  }

  /** 在根观察作用域执行任务；业务异常原样传播，不能由观测吞掉。 */
  public run<T>(task: () => T): T {
    return this.root.run(task);
  }

  /** 真实普通模型流开始；每次 Pi 暴露的调用单独记录，不推测供应商内部重试。 */
  public runModelCall<T>(call: () => T): T {
    this.lastAssistantStopReason = null;
    this.toolStartedSinceModel = false;
    this.modelDiagnostics = {};
    this.model?.end("ERROR", "MODEL_END_MISSING");
    this.model = this.start(
      "pi.model",
      this.agent ?? this.root,
      { "gen_ai.operation.name": "chat" },
      "CLIENT",
    );
    return this.model.run(call);
  }

  /** 按公开事件记录区间、计量与稳定错误分类，禁止写入原始异常和模型响应。 */
  public accept(event: AgentSessionEvent, measurement?: ModelCallMeasurement): void {
    switch (event.type) {
      case "agent_start":
        this.agent = this.start("pi.agent", this.root);
        break;
      case "agent_end":
        this.agent?.setAttributes({ "meerkat.agent.will_retry": event.willRetry });
        this.agent?.end();
        this.agent = null;
        break;
      case "message_update": {
        const update = event.assistantMessageEvent;
        if (update.type === "error") {
          const diagnostics = modelRequestDiagnostics(update.error.errorMessage);
          this.modelDiagnostics = {
            ...(diagnostics.providerStatusCode !== undefined
              ? { "meerkat.error.provider_status": diagnostics.providerStatusCode }
              : {}),
            ...(diagnostics.providerErrorCode
              ? { "meerkat.error.provider_code": diagnostics.providerErrorCode }
              : {}),
            ...(diagnostics.providerErrorParameter
              ? { "meerkat.error.provider_parameter": diagnostics.providerErrorParameter }
              : {}),
          };
          if (Object.keys(this.modelDiagnostics).length) {
            this.model?.setAttributes(this.modelDiagnostics);
            this.root.addEvent("model.request.error", this.modelDiagnostics);
          }
        }
        break;
      }
      case "message_end":
        if (event.message.role === "assistant" && this.model) {
          this.lastAssistantStopReason = event.message.stopReason;
          this.toolStartedSinceModel = false;
          const span = this.model;
          const usage = event.message.usage;
          const inputTokens = usage.input + usage.cacheRead + usage.cacheWrite;
          span.setAttributes({
            // Pi 初始化失败时可能返回内部配置 ID，不能将其当作外部模型名。
            ...(measurement?.succeeded ? { "gen_ai.request.model": event.message.model } : {}),
            // Pi 未取得用量时会初始化为全零；未知值不伪装为已观测计量。
            ...(inputTokens > 0 || usage.output > 0
              ? {
                  "gen_ai.usage.input_tokens": inputTokens,
                  "gen_ai.usage.output_tokens": usage.output,
                  "meerkat.usage.cache_read": usage.cacheRead,
                  "meerkat.usage.cache_write": usage.cacheWrite,
                  "meerkat.usage.total_tokens": usage.totalTokens,
                }
              : {}),
            ...(usage.cost.total > 0 ? { "meerkat.usage.cost": usage.cost.total } : {}),
            "meerkat.model.finish_reason": event.message.stopReason,
            ...(measurement?.firstTokenMs !== null && measurement?.firstTokenMs !== undefined
              ? { "meerkat.model.first_token_ms": measurement.firstTokenMs }
              : {}),
            ...(measurement?.outputMs !== null && measurement?.outputMs !== undefined
              ? { "meerkat.model.output_ms": measurement.outputMs }
              : {}),
            ...(measurement?.outputTokens !== null && measurement?.outputTokens !== undefined
              ? { "meerkat.model.output_tokens": measurement.outputTokens }
              : {}),
          });
          if (event.message.stopReason === "error") {
            span.setAttributes({
              "meerkat.error.stage": "model_output",
              "meerkat.error.type": "ModelResponseError",
              "meerkat.error.kind": "CODED_ERROR",
              "meerkat.error.detail_code": "MODEL_FAILED",
            });
          }
          this.pendingModels.set(event.message, { span, time: hrTime() });
          this.model = null;
        }
        break;
      case "tool_execution_start": {
        this.toolStartedSinceModel = true;
        const entryId =
          (event.parentToolCallId ? this.toolEntries.get(event.parentToolCallId) : undefined) ??
          declaredToolCallMessageId(this.manager(), event.toolCallId);
        if (entryId) this.toolEntries.set(event.toolCallId, entryId);
        this.tools.set(
          event.toolCallId,
          this.start(
            `tool.${event.toolName}`,
            (event.parentToolCallId ? this.tools.get(event.parentToolCallId) : undefined) ??
              this.agent ??
              this.root,
            {
              "pi.tool.name": event.toolName,
              "pi.tool.call_id": event.toolCallId,
              ...(event.parentToolCallId
                ? { "pi.tool.parent_call_id": event.parentToolCallId }
                : {}),
              ...(entryId ? { "pi.assistant_entry.id": entryId } : {}),
            },
          ),
        );
        break;
      }
      case "tool_execution_end": {
        const span = this.tools.get(event.toolCallId);
        if (event.isError)
          span?.setAttributes({
            "meerkat.error.stage": "tool_execution",
            "meerkat.error.kind": "CODED_ERROR",
            "meerkat.error.detail_code": "TOOL_FAILED",
          });
        span?.end(event.isError ? "ERROR" : "UNSET", event.isError ? "TOOL_FAILED" : undefined);
        this.tools.delete(event.toolCallId);
        break;
      }
      case "compaction_start":
        this.compaction = this.start("pi.compaction", this.root, {
          "meerkat.compaction.reason": event.reason,
        });
        break;
      case "compaction_end":
        this.compaction?.end(
          event.errorMessage ? "ERROR" : "UNSET",
          event.errorMessage ? "COMPACTION_FAILED" : undefined,
        );
        this.compaction = null;
        break;
      case "auto_retry_start":
      case "auto_retry_end":
      case "summarization_retry_scheduled":
      case "summarization_retry_attempt_start":
      case "summarization_retry_finished":
        this.root.addEvent(
          event.type,
          "attempt" in event ? { "meerkat.retry.attempt": event.attempt } : {},
        );
        break;
    }
  }

  /** 在 Pi 追加边界关联 Entry，再以实际响应结束时间关闭模型 Span，结束后不再修改。 */
  public appended(entry: SessionEntry): void {
    if (entry.type !== "message") return;
    if (entry.message.role === "user" && this.operation === "prompt" && !this.linkedUser) {
      this.linkedUser = true;
      this.root.setAttributes({ "pi.entry.id": entry.id });
    }
    if (entry.message.role === "assistant") {
      const pending = this.pendingModels.get(entry.message);
      if (pending) {
        pending.span.setAttributes({ "pi.entry.id": entry.id });
        pending.span.end(
          entry.message.stopReason === "error" ? "ERROR" : "UNSET",
          entry.message.stopReason === "error" ? "MODEL_FAILED" : undefined,
          pending.time,
        );
        this.pendingModels.delete(entry.message);
      }
    }
  }

  /** Associates the current Run for diagnostics without exposing model or tool contents. */
  public setRunId(runId: string): void {
    this.runId = runId;
    this.root.setAttributes({ "meerkat.run.id": runId });
  }

  /** Records bounded failure identity and stage; raw exception messages and stacks are omitted. */
  public recordFailure(error: unknown, stage: RunFailureStage, runId?: string): void {
    this.failureRecorded = true;
    const candidateName = errorField(error, "name") ?? "UnknownError";
    const errorType =
      typeof candidateName === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(candidateName)
        ? candidateName
        : "UnknownError";
    const code = errorField(error, "code");
    const detailCode =
      typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/u.test(code)
        ? code
        : typeof code === "number" && Number.isSafeInteger(code)
          ? String(code)
          : undefined;
    const associatedRunId = runId ?? this.runId;
    const attributes: TraceAttributes = {
      "meerkat.error.stage": stage,
      "meerkat.error.type": errorType,
      "meerkat.error.kind":
        stage === "tool_dispatch" &&
        this.lastAssistantStopReason === "toolUse" &&
        !this.toolStartedSinceModel
          ? "TOOL_DISPATCH_NOT_STARTED"
          : detailCode
            ? "CODED_ERROR"
            : "UNCLASSIFIED",
      ...(detailCode ? { "meerkat.error.detail_code": detailCode } : {}),
      ...(stage === "model_output" && this.lastAssistantStopReason === "error"
        ? this.modelDiagnostics
        : {}),
      ...(associatedRunId ? { "meerkat.run.id": associatedRunId } : {}),
    };
    this.root.setAttributes(attributes);
    this.root.addEvent("operation.failure", attributes);
    const activeTool = this.tools.size === 1 ? this.tools.values().next().value : null;
    const affected =
      stage === "tool_execution"
        ? activeTool
        : stage === "model_dispatch" || stage === "model_output"
          ? this.model
          : null;
    affected?.setAttributes(attributes);
  }

  /** Exposes durable Run closure state without changing recovery semantics. */
  public setRunFinalization(
    state: "committed" | "pending_recovery" | "failed" | "not_applicable",
  ): void {
    this.root.setAttributes({ "meerkat.run.finalization": state });
  }

  public extensionError(error: { extensionPath: string; event: string; error: string }): void {
    this.root.addEvent("extension_error", {
      "meerkat.extension.event": error.event,
      "meerkat.error.code": "EXTENSION_FAILED",
    });
  }

  /** 续写仅记录 Entry 引用，不记录动态提示、消息正文或供应商响应。 */
  public continuation(references: {
    requestEntryId?: string;
    targetEntryId?: string;
    rootEntryId?: string;
    recoveryOfEntryId?: string | undefined;
    continuationEntryId?: string;
  }): void {
    this.root.addEvent(
      "session.continuation",
      Object.fromEntries(
        Object.entries(references).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    );
  }

  /** 正常结束、实际失败和预期取消分别表达；重启不重开或补造历史 Span。 */
  public finish(outcome: "completed" | "error" | "interrupted"): void {
    if (outcome === "error" && !this.failureRecorded) {
      const modelFailed = this.lastAssistantStopReason === "error";
      this.recordFailure(
        {
          name: modelFailed ? "ModelResponseError" : "Error",
          ...(modelFailed ? { code: "MODEL_FAILED" } : {}),
        },
        modelFailed ? "model_output" : "runtime_event",
      );
    }
    for (const [message, pending] of this.pendingModels)
      pending.span.end(
        message.stopReason === "error" ? "ERROR" : "UNSET",
        message.stopReason === "error" ? "MODEL_FAILED" : undefined,
        pending.time,
      );
    this.pendingModels.clear();
    const status = outcome === "error" ? "ERROR" : "UNSET",
      code = outcome === "error" ? "OPERATION_FAILED" : undefined;
    for (const span of [...this.tools.values(), this.model, this.agent, this.compaction]) {
      span?.setAttributes({ "meerkat.operation.outcome": outcome });
      span?.end(status, code);
    }
    this.tools.clear();
    this.toolEntries.clear();
    this.root.setAttributes({ "meerkat.operation.outcome": outcome });
    this.root.end(status, code);
  }

  private start(
    name: string,
    parent: TelemetrySpanHandle,
    attributes: TraceAttributes = {},
    kind: "INTERNAL" | "CLIENT" = "INTERNAL",
  ): TelemetrySpanHandle {
    return this.telemetry.startSpan(name, {
      parent,
      kind,
      attributes: { ...this.attributes, ...attributes },
    });
  }
}

/** Read only data properties; unknown exceptions must not execute getters or escape observation. */
function errorField(error: unknown, key: "name" | "code"): unknown {
  if (!error || typeof error !== "object") return key === "name" ? "NonErrorThrow" : undefined;
  try {
    return (
      Object.getOwnPropertyDescriptor(error, key)?.value ??
      (key === "name"
        ? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(error), key)?.value
        : undefined)
    );
  } catch {
    return undefined;
  }
}
