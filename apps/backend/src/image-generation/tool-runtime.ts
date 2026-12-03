import { isDeepStrictEqual } from "node:util";
import type {
  ExtensionToolContext,
  InlineExtension,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  imageBatchInputSchema,
  imageSingleInputSchema,
  imageSingleResultSchema,
  type ImageBatchItem,
  type ImageBatchInput,
  type ImageSingleInput,
  type ImageFailure,
  type ImageGenerationResult,
} from "@meerkat/protocol";
import { createImageGenerationTool, createSingleImageGenerationTool } from "@meerkat/agent-tools";
import type {
  AgentToolExecutionContext,
  ToolInvocation,
  ToolResultMaterial,
} from "@meerkat/tool-execution";
import type { SessionToolLifecycle } from "../session/tools/tool-lifecycle.js";
import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";
import type { SessionModelRuntime } from "../session/host/model-runtime.js";
import type { AttachmentService } from "../attachment/service.js";
import type { SessionImageRequests } from "./session.js";
import type { ImageGenerationModels } from "./models.js";
import { MAX_IMAGE_INPUT_BYTES } from "./models.js";
import { prepareImageToolInput } from "./tool-input.js";
import { executeSingleImageGeneration } from "./execution.js";
import { aggregateImageBatch, imageToolResultMaterial } from "./tool-result.js";
import { assertImageHistoryExecution } from "./history.js";
import { batchSessionAppends } from "../session/history/append-observer.js";
import { ApiServiceError } from "../server/errors.js";

interface Lease {
  resolved: ReturnType<ImageGenerationModels["resolve"]>;
  failure: ImageFailure | undefined;
}
interface PreparedImageCall {
  input: ImageSingleInput | ImageBatchInput;
  lease: Lease;
  ownsLease: boolean;
  result?: ImageGenerationResult;
}
interface ImageToolRuntimeOptions {
  manager: SessionManager;
  tools: SessionToolLifecycle;
  storage: SessionRuntimeStorage;
  models: SessionModelRuntime;
  attachments: AttachmentService;
  requests: SessionImageRequests;
}

/** Adapts independent image functions to Pi calls; page reception is only an optional input adapter. */
export class ImageToolRuntime {
  private readonly prepared = new Map<string, PreparedImageCall>();
  private readonly callIds = new Map<string, string>();
  public readonly tools;
  public readonly extension: InlineExtension;

  public constructor(private readonly options: ImageToolRuntimeOptions) {
    this.tools = {
      generate_images: createImageGenerationTool(
        (input, context, native) =>
          this.executeBatch(imageBatchInputSchema.parse(input), context, native),
        (input) => prepareImageToolInput(input, true, options.requests, options.models.images),
      ),
      generate_image: createSingleImageGenerationTool(
        (input, context) => this.executeSingle(imageSingleInputSchema.parse(input), context),
        (input) => prepareImageToolInput(input, false, options.requests, options.models.images),
      ),
    };
    this.extension = {
      name: "meerkat-image-tools",
      hidden: true,
      factory: (pi) => {
        pi.on("tool_execution_end", (event) => {
          if (event.toolName === "generate_images" || event.toolName === "generate_image")
            this.release(event.toolCallId);
        });
        pi.on("agent_settled", () => this.releaseAll());
        pi.on("session_shutdown", () => this.releaseAll());
      },
    };
  }

  /** Saves fixed input and optional page consumption together, before policy can display an approval. */
  public prepare(toolCallId: string, toolName: string, value: unknown, action: () => void): void {
    if (toolName !== "generate_images" && toolName !== "generate_image") {
      action();
      return;
    }
    const call = this.options.tools.describe(toolCallId);
    const input =
      toolName === "generate_images"
        ? imageBatchInputSchema.parse(value)
        : imageSingleInputSchema.parse(value);
    const parent = call.parentInvocationId ? this.prepared.get(call.parentInvocationId) : undefined;
    let ownsLease = false;
    let lease: Lease;
    if (toolName === "generate_image" && parent && "count" in parent.input) {
      const { count, ...single } = parent.input;
      void count;
      if (!isDeepStrictEqual(single, input))
        throw new ApiServiceError("INVALID_REQUEST", "图片子调用不能更换父调用的固定规格。");
      lease = parent.lease;
    } else {
      if (toolName === "generate_image" && this.options.requests.active)
        throw new ApiServiceError(
          "INVALID_REQUEST",
          "当前图片入口须通过 generate_images 消费其固定计划。",
        );
      const state: { failure: ImageFailure | undefined } = { failure: undefined };
      const resolved = this.options.models.images.resolve(
        input,
        (failure) => {
          state.failure = failure;
        },
        call.id,
      );
      lease = {
        resolved,
        get failure() {
          return state.failure;
        },
        set failure(value) {
          state.failure = value;
        },
      };
      ownsLease = true;
    }
    const captured = { input, lease, ownsLease };
    this.prepared.set(call.id, captured);
    this.callIds.set(toolCallId, call.id);
    try {
      this.validate(toolCallId);
      const entry =
        toolName === "generate_images" && this.options.requests.active
          ? this.options.requests.executable()
          : null;
      if (entry) {
        const original = entry.originalRequestId
          ? this.options.requests.get(entry.originalRequestId, false, false)?.result
          : entry.replacesUserEntryId
            ? this.options.requests.forUser(entry.replacesUserEntryId)?.result
            : null;
        if (original)
          assertImageHistoryExecution(original, entry, lease.resolved.executionSnapshot);
      }
      batchSessionAppends(this.options.manager, () => {
        action();
        if (entry) this.options.requests.consume(entry.requestId, toolCallId, call.id);
      });
    } catch (error) {
      this.release(toolCallId);
      throw error;
    }
  }

  /** Rechecks the captured model and source immediately before dispatch, without silently replacing them. */
  public validate(toolCallId: string): void {
    const call = this.options.tools.describe(toolCallId);
    if (call.toolName !== "generate_images" && call.toolName !== "generate_image") return;
    const captured = this.prepared.get(call.id);
    if (
      !captured ||
      this.options.models.images.configurationKey(
        captured.input.providerId,
        captured.input.modelId,
      ) !== captured.lease.resolved.configurationKey
    )
      throw new ApiServiceError("INVALID_REQUEST", "图片模型配置已变化，请重新发起调用。");
    if (captured.input.sourceAttachmentId) {
      const ref = this.options.attachments.requireSessionAccess(
        call.sessionId,
        captured.input.sourceAttachmentId,
      );
      if (ref.size > MAX_IMAGE_INPUT_BYTES)
        throw new ApiServiceError("INVALID_REQUEST", "图片来源超过输入上限。");
    }
  }

  /** Validates image capabilities without adding body reads to unrelated tool dispatches. */
  public beforeExecute(invocation: ToolInvocation): void {
    if (invocation.toolName === "generate_images" || invocation.toolName === "generate_image")
      this.validate(invocation.toolCallId);
  }

  /** Keeps canonical generation facts after extension hooks; content and explicit hook errors remain effective. */
  public finalize(toolCallId: string, material: ToolResultMaterial): ToolResultMaterial {
    const id = this.callIds.get(toolCallId);
    const result = id ? this.prepared.get(id)?.result : undefined;
    if (!result) return material;
    return {
      ...material,
      details: result,
      isError: material.isError || imageToolResultMaterial(result).isError,
    };
  }

  private async executeSingle(input: ImageSingleInput, context: AgentToolExecutionContext) {
    const call = this.options.tools.describe(context.toolCallId);
    const captured = this.requirePrepared(call.id, input);
    captured.lease.failure = undefined;
    const result = await executeSingleImageGeneration(input, {
      sessionId: call.sessionId,
      invocationId: call.id,
      resolved: captured.lease.resolved,
      models: this.options.models,
      attachments: this.options.attachments,
      signal: context.abortSignal,
      providerFailure: () => captured.lease.failure,
      beforeRequest: () => this.validate(context.toolCallId),
    });
    captured.result = result;
    if (result.outcome !== "succeeded")
      this.options.tools.setFinalStatus(
        context.toolCallId,
        result.outcome === "unknown"
          ? "unknown"
          : result.outcome === "not_started"
            ? "cancelled"
            : "failed",
      );
    return imageToolResultMaterial(result);
  }

  private async executeBatch(
    input: ImageBatchInput,
    context: AgentToolExecutionContext,
    native: unknown,
  ) {
    if (
      !native ||
      typeof native !== "object" ||
      !("executeTool" in native) ||
      typeof native.executeTool !== "function"
    )
      throw new Error("图片编排需要 Pi 的嵌套调用上下文。");
    const pi = native as ExtensionToolContext;
    const parent = this.options.tools.describe(context.toolCallId);
    const captured = this.requirePrepared(parent.id, input);
    const { count, ...single } = input;
    const items: ImageBatchItem[] = [];
    for (let itemIndex = 0; itemIndex < count; itemIndex += 1) {
      if (context.abortSignal?.aborted) break;
      this.validate(context.toolCallId);
      const outcome = await this.options.tools.waitForChild(context.toolCallId, () =>
        pi.executeTool(
          "generate_image",
          single,
          context.abortSignal ? { signal: context.abortSignal } : {},
        ),
      );
      const child = this.options.tools.describe(outcome.toolCall.id);
      const bodies = this.options.storage.queries
        .invocationBodies(parent.sessionId, [child])
        .get(child.id);
      if (!bodies?.resultEntryId) throw new Error("图片子结果尚未提交。");
      const stored = bodies.detail;
      const material =
        stored.result && typeof stored.result === "object" && !Array.isArray(stored.result)
          ? stored.result
          : null;
      const parsed = imageSingleResultSchema.safeParse(material?.["details"]);
      const item: ImageBatchItem = {
        ...(parsed.success
          ? parsed.data.item
          : {
              state: "failed" as const,
              reasonCode: "NOT_STARTED" as const,
              images: [],
            }),
        itemIndex,
        childInvocationId: child.id,
        resultEntryId: bodies.resultEntryId,
      };
      items.push(item);
      // Pi returns errors as values; every failure is inspected before another paid item can start.
      if (
        outcome.isError &&
        (!parsed.success ||
          item.state === "succeeded" ||
          item.state === "unknown" ||
          item.state === "not_started" ||
          item.failure?.stage === "storage" ||
          item.failure?.stage === "validation" ||
          item.failure?.stage === "download" ||
          item.failure?.code === "OUTPUT_SIZE_REJECTED")
      )
        break;
    }
    const result = aggregateImageBatch(
      parent.sessionId,
      input,
      items,
      captured.lease.resolved.executionSnapshot,
      context.abortSignal?.aborted === true,
    );
    captured.result = result;
    return imageToolResultMaterial(result);
  }

  private requirePrepared(
    id: string,
    input: ImageSingleInput | ImageBatchInput,
  ): PreparedImageCall {
    const captured = this.prepared.get(id);
    if (!captured || !isDeepStrictEqual(captured.input, input))
      throw new Error("图片调用缺少固定执行能力。");
    return captured;
  }
  private release(toolCallId: string): void {
    const id = this.callIds.get(toolCallId);
    if (!id) return;
    const captured = this.prepared.get(id);
    if (captured?.ownsLease) captured.lease.resolved.dispose();
    this.prepared.delete(id);
    this.callIds.delete(toolCallId);
  }
  private releaseAll(): void {
    for (const captured of this.prepared.values())
      if (captured.ownsLease) captured.lease.resolved.dispose();
    this.prepared.clear();
    this.callIds.clear();
  }
}
