import type { ImageContent } from "@earendil-works/pi-ai";
import {
  imageSingleResultSchema,
  type ImageFailure,
  type ImageSingleInput,
  type ImageSingleResult,
} from "@meerkat/protocol";
import { IMAGE_GENERATION_TIMEOUT_MS, getErrorReason } from "@meerkat/model-providers";
import type { SessionModelRuntime } from "../session/host/model-runtime.js";
import type { AttachmentService } from "../attachment/service.js";
import type { ImageGenerationModels } from "./models.js";
import { MAX_IMAGE_INPUT_BYTES, MAX_IMAGE_OUTPUT_BYTES } from "./models.js";
import { ImageOutputValidationError, validateImageBytes } from "./image-bytes.js";
import { getLogger } from "../logging.js";

const log = getLogger("image.execution");

export interface ImageSingleExecutionContext {
  readonly sessionId: string;
  readonly invocationId: string;
  readonly resolved: ReturnType<ImageGenerationModels["resolve"]>;
  readonly models: SessionModelRuntime;
  readonly attachments: AttachmentService;
  readonly signal: AbortSignal | undefined;
  readonly providerFailure: () => ImageFailure | undefined;
  /** Rechecks the captured model/attachment capabilities after asynchronous source loading. */
  readonly beforeRequest: () => void;
}

/** Executes exactly one provider request using fixed capabilities; never reads page state or retries. */
export async function executeSingleImageGeneration(
  input: ImageSingleInput,
  context: ImageSingleExecutionContext,
): Promise<ImageSingleResult> {
  const { resolved, signal } = context;
  const item: ImageSingleResult["item"] = {
    itemIndex: 0,
    state: "not_started",
    reasonCode: "NOT_STARTED",
    images: [],
  };
  const started = Date.now();
  let dispatched = false;
  let status: number | null = null;
  try {
    signal?.throwIfAborted();
    const source = input.sourceAttachmentId
      ? await context.attachments.loadAttachment(
          input.sourceAttachmentId,
          signal,
          context.sessionId,
        )
      : null;
    if (source && source.size > MAX_IMAGE_INPUT_BYTES) throw new Error("图片来源超过输入上限。");
    context.beforeRequest();
    signal?.throwIfAborted();
    dispatched = true;
    const response = await context.models.runtime.generateImages(
      resolved.model,
      {
        input: [
          { type: "text", text: input.prompt },
          ...(source
            ? [
                {
                  type: "image" as const,
                  data: source.data.toString("base64"),
                  mimeType: source.mediaType,
                },
              ]
            : []),
        ],
      },
      {
        apiKey: resolved.apiKey,
        maxRetries: 0,
        timeoutMs: IMAGE_GENERATION_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
        onResponse: (value) => {
          status = value.status;
        },
      },
    );
    const images = response.output.filter((block): block is ImageContent => block.type === "image");
    let outputFailure: "INVALID_IMAGE" | "SAVE_FAILED" | null = null;
    let totalBytes = 0;
    try {
      for (const image of images) {
        const dimensions = validateImageBytes(
          image,
          Math.max(0, MAX_IMAGE_OUTPUT_BYTES - totalBytes),
        );
        totalBytes += Buffer.byteLength(image.data, "base64");
        const ref = context.attachments.captureImage(image.data, image.mimeType, context.sessionId);
        item.images.push({
          canonical: { type: "attachment", attachmentId: ref.id, mediaType: ref.mediaType },
          ...dimensions,
        });
      }
    } catch (error) {
      outputFailure = error instanceof ImageOutputValidationError ? "INVALID_IMAGE" : "SAVE_FAILED";
      item.failure = {
        stage: outputFailure === "INVALID_IMAGE" ? "validation" : "storage",
        code: outputFailure === "INVALID_IMAGE" ? "VALIDATION_FAILED" : "STORAGE_FAILED",
      };
    }
    if (response.responseId) item.responseId = response.responseId;
    if (response.usage) item.usage = response.usage;
    const failure = context.providerFailure();
    const rejected = status !== null && [400, 401, 402, 403, 404, 422, 429].includes(status);
    item.state =
      outputFailure || failure?.stage === "download"
        ? "failed"
        : images.length && response.stopReason === "stop"
          ? "succeeded"
          : response.stopReason === "stop" || rejected
            ? "failed"
            : "unknown";
    item.reasonCode =
      outputFailure ??
      (failure?.stage === "download"
        ? "DOWNLOAD_FAILED"
        : item.state === "succeeded"
          ? null
          : response.stopReason === "stop"
            ? "NO_IMAGE"
            : rejected
              ? "UPSTREAM_REJECTED"
              : "OUTCOME_UNKNOWN");
    if (failure) item.failure ??= failure;
    if (response.stopReason !== "stop") {
      const message = getErrorReason(response.errorMessage, [resolved.apiKey]);
      item.failure ??= {
        stage: "request",
        code: response.stopReason === "aborted" ? "ABORTED" : "REQUEST_FAILED",
        ...(status === null ? {} : { httpStatus: status }),
        ...(message ? { message } : {}),
      };
    }
  } catch (error) {
    item.state = dispatched ? "unknown" : "not_started";
    item.reasonCode = dispatched ? "OUTCOME_UNKNOWN" : "NOT_STARTED";
    const message = dispatched ? getErrorReason(error, [resolved.apiKey]) : undefined;
    item.failure = context.providerFailure() ?? {
      stage: dispatched ? "request" : "validation",
      code: signal?.aborted ? "ABORTED" : dispatched ? "REQUEST_FAILED" : "INVALID_REQUEST",
      ...(status === null ? {} : { httpStatus: status }),
      ...(message ? { message } : {}),
    };
  }
  item.elapsedMs = Date.now() - started;
  if (item.failure && !signal?.aborted && item.failure.code !== "ABORTED")
    log.error("Image generation item failed", {
      sessionId: context.sessionId,
      invocationId: context.invocationId,
      stage: item.failure.stage,
      errorCode: item.failure.code,
      httpStatus: item.failure.httpStatus,
      outcome: item.state,
      reasonCode: item.reasonCode,
      elapsedMs: item.elapsedMs,
    });
  return imageSingleResultSchema.parse({
    type: "meerkat.image-result.v1",
    kind: "single",
    originSessionId: context.sessionId,
    input,
    executionSnapshot: resolved.executionSnapshot,
    outcome: item.state,
    item,
    stopped: signal?.aborted === true,
  });
}
