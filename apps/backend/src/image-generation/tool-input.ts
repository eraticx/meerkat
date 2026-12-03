import {
  imageBatchInputSchema,
  imageSingleInputSchema,
  imageToolArgumentsSchema,
  imageSingleArgumentsSchema,
  type ImageBatchInput,
  type ImageSingleInput,
} from "@meerkat/protocol";
import type { ImageGenerationModels } from "./models.js";
import type { SessionImageRequests } from "./session.js";
import { resolveImageToolRequest } from "./tool-request.js";
import { resolveImagePrompt } from "./prompt-text.js";
import { ApiServiceError } from "../server/errors.js";

/** Resolves defaults once; explicit page constraints cannot be silently changed by tool arguments. */
export function prepareImageToolInput(
  value: unknown,
  batch: true,
  requests: SessionImageRequests,
  models: ImageGenerationModels,
): ImageBatchInput;
export function prepareImageToolInput(
  value: unknown,
  batch: false,
  requests: SessionImageRequests,
  models: ImageGenerationModels,
): ImageSingleInput;
export function prepareImageToolInput(
  value: unknown,
  batch: boolean,
  requests: SessionImageRequests,
  models: ImageGenerationModels,
): ImageBatchInput | ImageSingleInput {
  const parsed = (batch ? imageToolArgumentsSchema : imageSingleArgumentsSchema).parse(value);
  if (batch && requests.active) {
    const defaults = requests.executable();
    const args = imageToolArgumentsSchema.parse(parsed);
    if (
      (args.count !== undefined && args.count !== defaults.count) ||
      (args.sourceAttachmentId !== undefined &&
        args.sourceAttachmentId !== defaults.sourceAttachmentId)
    )
      throw new ApiServiceError("INVALID_REQUEST", "本次图片入口的数量和来源不能在执行时改变。");
    const { count, sourceAttachmentId, ...choices } = args;
    void count;
    void sourceAttachmentId;
    const { request, prompt } = resolveImageToolRequest(defaults, choices);
    const original = request.originalRequestId
      ? requests.get(request.originalRequestId, false, false)?.result
      : null;
    return imageBatchInputSchema.parse({
      prompt: resolveImagePrompt(prompt, request, original),
      operation: request.operation,
      providerId: request.providerId,
      modelId: request.modelId,
      count: request.count,
      ...(request.sourceAttachmentId ? { sourceAttachmentId: request.sourceAttachmentId } : {}),
      ...(request.aspectRatio ? { aspectRatio: request.aspectRatio } : {}),
      ...(request.resolution ? { resolution: request.resolution } : {}),
    });
  }
  const available = models
    .list()
    .find(
      (candidate) =>
        (!parsed.providerId || candidate.providerId === parsed.providerId) &&
        (!parsed.modelId || candidate.modelId === parsed.modelId) &&
        candidate.imageCapabilities.includes(parsed.operation),
    );
  if (!available)
    throw new ApiServiceError("MODEL_NOT_FOUND", "没有支持本次操作的已启用图片模型。");
  const input = {
    ...parsed,
    providerId: parsed.providerId ?? available.providerId,
    modelId: parsed.modelId ?? available.modelId,
  };
  if (input.aspectRatio === null) delete input.aspectRatio;
  if (input.resolution === null) delete input.resolution;
  return batch
    ? imageBatchInputSchema.parse({ ...input, count: "count" in parsed ? (parsed.count ?? 1) : 1 })
    : imageSingleInputSchema.parse(input);
}
