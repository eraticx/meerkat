import { z } from "zod";
import {
  imageOperationSchema,
  imageAspectRatioSchema,
  imageResolutionSchema,
  imageRequestSchema,
  type ImageRequest,
  type CurrentImageRequest,
} from "@meerkat/protocol";
import { ApiServiceError } from "../server/errors.js";

/** 模型可决定的执行参数，不含图片数量；null 表示取消对应的输出或风格设置。 */
const imageToolInputSchema = z
  .object({
    prompt: z.string().trim().min(1).max(100_000),
    providerId: z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .optional(),
    modelId: z.string().trim().min(1).optional(),
    operation: imageOperationSchema,
    aspectRatio: imageAspectRatioSchema.nullable().optional(),
    resolution: imageResolutionSchema.nullable().optional(),
    stylePreset: z
      .enum(["cyberpunk", "cinematic", "anime", "3d", "photographic", "retro"])
      .nullable()
      .optional(),
  })
  .strict();

/**
 * 将本轮设置与模型调用参数合并，保留提交身份及用户选择的数量；实际参数在执行快照中冻结。
 * 数量不属于工具参数；历史重试及替换保留原参数，非法参数在供应商调用前拒绝。
 */
export function resolveImageToolRequest(
  defaults: ImageRequest,
  input: unknown,
): { request: ImageRequest; prompt: string } {
  const parsed = imageToolInputSchema.safeParse(input);
  if (!parsed.success) throw new ApiServiceError("INVALID_REQUEST", "图片工具参数无效。");
  const { prompt, aspectRatio, resolution, stylePreset, ...choices } = parsed.data;
  const request: CurrentImageRequest = {
    ...defaults,
    providerId: choices.providerId ?? defaults.providerId,
    modelId: choices.modelId ?? defaults.modelId,
    operation: choices.operation,
    count: defaults.count,
  };
  if (aspectRatio === null) delete request.aspectRatio;
  else if (aspectRatio !== undefined) request.aspectRatio = aspectRatio;
  if (resolution === null) delete request.resolution;
  else if (resolution !== undefined) request.resolution = resolution;
  if (stylePreset === null) delete request.stylePreset;
  else if (stylePreset !== undefined) request.stylePreset = stylePreset;
  if (request.operation === "text-to-image" && defaults.sourceAttachmentId)
    throw new ApiServiceError("INVALID_REQUEST", "本轮已选择来源图片，不能在执行时丢弃来源。");
  if (
    (defaults.originalRequestId || defaults.replacesUserEntryId) &&
    [...new Set([...Object.keys(defaults), ...Object.keys(request)])].some(
      (key) => request[key as keyof ImageRequest] !== defaults[key as keyof ImageRequest],
    )
  )
    throw new ApiServiceError("INVALID_REQUEST", "历史重试和消息替换需要保留原图片参数及来源。");
  const validated = imageRequestSchema.safeParse(request);
  if (!validated.success)
    throw new ApiServiceError("INVALID_REQUEST", "图片操作与来源或本轮明确的编辑要求不匹配。");
  return { request: validated.data, prompt };
}

/** 从 v1 请求及已保存的工具输入复原参数；非法输入抛错，不触发执行。 */
export function projectImageToolRequest(defaults: ImageRequest, input: unknown): ImageRequest {
  return resolveImageToolRequest(defaults, input).request;
}
