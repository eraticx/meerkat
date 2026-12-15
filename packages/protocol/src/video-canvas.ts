import { z } from "zod";

import { imageOperationSchema, type ImageOperation } from "./image-capabilities.js";
import {
  imageAspectRatioSchema,
  imagePixelSizeSchema,
  imagePixelSizesSchema,
  imageQualitySchema,
  imageResolutionSchema,
  normalizeImagePixelSize,
} from "./image-output.js";
import { configuredModelIdSchema, modelEndpointTypeSchema } from "./model-providers.js";
import { imageMediaTypeSchema } from "./attachments.js";
import { compactUuidSchema } from "./uuid.js";
import {
  videoModelAspectRatioSchema,
  canvasVideoSpecificationSchema,
  type CanvasVideoSpecification,
  type VideoPixelSize,
  videoPixelSizeSchema,
  videoResolutionSchema,
} from "./video-models.js";

/** 内容类型保持稳定，生成动作单独描述可执行操作。 */
export const canvasNodeTypeSchema = z.enum(["text", "image", "video", "audio"]);
export type CanvasNodeType = z.infer<typeof canvasNodeTypeSchema>;
export const canvasActionSchema = z.enum(["optimize-prompt", "generate-image", "generate-video"]);
export type CanvasAction = z.infer<typeof canvasActionSchema>;

/** 画布选择使用配置身份；外部 modelId 只出现在目录和实际模型快照中。 */
export const canvasModelSelectionSchema = z
  .object({ providerId: compactUuidSchema, modelConfigId: configuredModelIdSchema })
  .strict();
export type CanvasModelSelection = z.infer<typeof canvasModelSelectionSchema>;

/** 同一份配置生成的非敏感模型身份，可作为执行 metadata.model 保存。 */
export const canvasModelSnapshotSchema = canvasModelSelectionSchema.extend({
  modelId: z.string().min(1).max(200),
  endpointType: modelEndpointTypeSchema,
  providerName: z.string().min(1).max(100),
  modelName: z.string().min(1).max(200),
});
export type CanvasModelSnapshot = z.infer<typeof canvasModelSnapshotSchema>;

/** 标签只绑定稳定引用 ID；普通文字中的 @ 不参与关系解析。 */
export const canvasPromptSchema = z
  .object({
    segments: z
      .array(
        z.discriminatedUnion("type", [
          z.object({ type: z.literal("text"), text: z.string().max(32_000) }).strict(),
          z.object({ type: z.literal("reference"), referenceId: compactUuidSchema }).strict(),
        ]),
      )
      .max(1_000),
  })
  .strict()
  .refine(
    (prompt) =>
      prompt.segments.reduce(
        (size, part) => size + (part.type === "text" ? part.text.length : 64),
        0,
      ) <= 32_000,
    "提示词总长度超过上限。",
  );
export type CanvasPrompt = z.infer<typeof canvasPromptSchema>;

/** 画布保存尺寸预设和可选清晰度，兼容旧草稿中的未完成像素尺寸。 */
export const canvasImageParametersSchema = z
  .object({
    aspectRatio: imageAspectRatioSchema.optional(),
    resolution: imageResolutionSchema.optional(),
    customSize: z.string().max(32).optional(),
    quality: imageQualitySchema.optional(),
  })
  .strict();
export type CanvasImageParameters = z.infer<typeof canvasImageParametersSchema>;

/**
 * 从当前模型的列表解析所选尺寸，兼容旧草稿的像素格式与比例设置。
 * @param parameters 节点草稿的输出参数，省略尺寸时优先匹配旧比例，再取首项。
 * @param model 当前模型公布的输出规格，未选模型时可省略。
 * @returns 规范化尺寸或阻塞提示。两者均为 null 时使用原预设。
 */
export function resolveCanvasImageSize(
  parameters: CanvasImageParameters,
  model: CanvasImageModel["parameters"] | undefined,
): { size: string | null; issue: null } | { size: null; issue: string } {
  const { customSize, aspectRatio } = parameters;
  const sizes = model?.sizes;
  if (!customSize?.trim()) {
    const legacySize = aspectRatio && model?.legacySizesByAspectRatio?.[aspectRatio];
    if (legacySize && sizes?.includes(legacySize)) return { size: legacySize, issue: null };
    return { size: sizes?.[0] ?? null, issue: null };
  }
  const size = normalizeImagePixelSize(customSize);
  if (size && sizes?.includes(size)) return { size, issue: null };
  return {
    size: null,
    issue: sizes?.length
      ? "所选像素尺寸已失效，请重新选择。"
      : "请清除原像素尺寸，再选择比例或分辨率。",
  };
}

/** 文本优化暂用模型已配置的参数；不开放未经适配的节点级覆写。 */
export const canvasPromptParametersSchema = z.object({}).strict();
export type CanvasPromptParameters = z.infer<typeof canvasPromptParametersSchema>;

/** 草稿允许暂时不选模型。 */
const draftModelSchema = z
  .object({
    providerId: compactUuidSchema.nullable(),
    modelConfigId: configuredModelIdSchema.nullable(),
  })
  .strict();
export const canvasImageGenerationSchema = z
  .object({
    prompt: canvasPromptSchema,
    actions: z
      .object({
        "optimize-prompt": z
          .object({ model: draftModelSchema, parameters: canvasPromptParametersSchema })
          .strict(),
        "generate-image": z
          .object({
            model: draftModelSchema,
            // 兼容已有草稿。解析后只保留模型与参数，实际操作由输入图决定。
            operation: imageOperationSchema.nullable().optional(),
            parameters: canvasImageParametersSchema,
          })
          .strict()
          .transform(({ model, parameters }) => ({ model, parameters })),
      })
      .strict(),
  })
  .strict();
export type CanvasImageGeneration = z.infer<typeof canvasImageGenerationSchema>;

/** 输入上限区分本地已实现限制与尚未核实的提供商限制。 */
export const canvasImageModelSchema = canvasModelSnapshotSchema.extend({
  action: z.literal("generate-image"),
  operations: z.array(imageOperationSchema).min(1),
  parameters: z
    .object({
      aspectRatios: z.array(imageAspectRatioSchema),
      resolutions: z.array(imageResolutionSchema),
      /** 模型支持的渲染清晰度，与像素尺寸独立。 */
      qualities: z.array(imageQualitySchema).optional(),
      /** 画布采用的尺寸列表，来自模型内置规格或手动覆盖。 */
      sizes: imagePixelSizesSchema.optional(),
      /** 继承尺寸列表时，用原比例对应的像素尺寸还原旧草稿。 */
      legacySizesByAspectRatio: z
        .partialRecord(imageAspectRatioSchema, imagePixelSizeSchema)
        .optional(),
      defaults: canvasImageParametersSchema,
      defaultSource: z.enum(["adapter", "provider"]),
    })
    .strict(),
  limits: z
    .object({
      maxInputImages: z.number().int().positive(),
      maxInputBytes: z.number().int().positive(),
      /** 本次所有可发布图片合计的字节预算。 */
      maxOutputBytes: z.number().int().positive(),
      requestedCount: z.literal(1),
      maxReturnedImages: z.literal(4),
      maxPromptCharacters: z.number().int().positive().nullable(),
      mediaTypes: z.array(imageMediaTypeSchema),
      squareInputOnly: z.boolean(),
      inputBytesExclusive: z.boolean(),
      providerConstraintsVerified: z.boolean(),
    })
    .strict(),
});
export type CanvasImageModel = z.infer<typeof canvasImageModelSchema>;

/** 图片操作解析成功时给出实际操作，失败时给出阻塞提示。 */
export type ResolvedCanvasImageOperation =
  { operation: ImageOperation; issue: null } | { operation: null; issue: string };

/**
 * 按显式输入图和模型能力选择适配器操作。带图时将提示词与图片交给图片模型处理。
 * @param inputImageCount 显式输入图数量，节点主图单独管理。
 * @param model 所选模型公布的有效操作和输入限制。
 * @returns 可执行的图片操作或一项阻塞提示。仅支持参考生成的模型仍可处理带图请求。
 */
export function resolveCanvasImageOperation(
  inputImageCount: number,
  model: Pick<CanvasImageModel, "operations" | "limits">,
): ResolvedCanvasImageOperation {
  const { operations, limits } = model;
  if (inputImageCount === 0)
    return operations.includes("text-to-image")
      ? { operation: "text-to-image", issue: null }
      : { operation: null, issue: "当前模型需要输入图。请添加输入图或选择支持文生图的模型。" };

  const operation = operations.includes("image-edit")
    ? "image-edit"
    : operations.includes("image-to-image")
      ? "image-to-image"
      : null;
  if (!operation)
    return { operation: null, issue: "当前模型仅支持文生图。请更换模型或移除输入图。" };
  if (inputImageCount > limits.maxInputImages)
    return {
      operation: null,
      issue: `当前模型最多支持 ${limits.maxInputImages} 张输入图，当前已选 ${inputImageCount} 张，请移除多余输入图或更换模型。`,
    };

  return { operation, issue: null };
}

/** 视频草稿保存时长和当前格式的输出参数。保留旧草稿的画幅和分辨率。 */
export const canvasVideoGenerationSchema = z
  .object({
    prompt: z.string().max(32_000),
    actions: z
      .object({
        "generate-video": z
          .object({
            model: draftModelSchema,
            parameters: z
              .object({
                durationSeconds: z.int().positive().optional(),
                size: videoPixelSizeSchema.optional(),
                aspectRatio: videoModelAspectRatioSchema.optional(),
                resolution: videoResolutionSchema.optional(),
              })
              .strict(),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();
export type CanvasVideoGeneration = z.infer<typeof canvasVideoGenerationSchema>;

/** 画布视频目录沿用设置的模型规格并附上稳定配置身份。 */
export const canvasVideoModelSchema = canvasModelSnapshotSchema
  .extend({
    action: z.literal("generate-video"),
    specification: canvasVideoSpecificationSchema,
  })
  .strict();
export type CanvasVideoModel = z.infer<typeof canvasVideoModelSchema>;

type VideoParameters = CanvasVideoGeneration["actions"]["generate-video"]["parameters"];

/** 旧模型配置和草稿共用的尺寸预设。768P 采用 H3 原生画布，不按比例推算宽高。 */
export const legacyVideoSizes: Readonly<Partial<Record<string, VideoPixelSize>>> = {
  "720P/16:9": "1280x720",
  "720P/9:16": "720x1280",
  "768P/16:9": "1344x768",
  "768P/9:16": "768x1344",
  "1080P/16:9": "1920x1080",
  "1080P/9:16": "1080x1920",
};

/**
 * 按模型规格还原草稿默认值并检查选项。画布与 Backend 在提交前共用此结果。
 * @param parameters 当前节点的草稿，不修改传入值。
 * @param spec 所选模型的有效参数和能力。
 * @param hasFirstFrame 是否引用了首帧，MiniMax 在此模式由图片决定画幅。
 * @returns 可选时长、当前参数及首个阻塞原因。存在阻塞时不得提交。
 */
export function resolveCanvasVideoParameters(
  parameters: VideoParameters,
  spec: CanvasVideoSpecification,
  hasFirstFrame: boolean,
) {
  const durations =
    spec.format === "minimax-h3"
      ? Array.from(
          { length: spec.durationSeconds.max - spec.durationSeconds.min + 1 },
          (_, i) => spec.durationSeconds.min + i,
        )
      : spec.durations;
  const durationSeconds =
    parameters.durationSeconds ??
    (spec.format === "minimax-h3" ? spec.durationSeconds.default : spec.defaultDuration);
  const operation = hasFirstFrame ? "first-frame-to-video" : "text-to-video";
  let issue: string | null = null;
  if (!spec.operations.includes(operation))
    issue = hasFirstFrame
      ? "所选模型不支持首帧，请移除首帧或更换模型。"
      : "所选模型需要一张 PNG 首帧。";
  else if (!durations.includes(durationSeconds)) issue = "请重新选择输出时长。";

  if (spec.format === "seconds-size") {
    const legacy = parameters.resolution || parameters.aspectRatio;
    const size =
      parameters.size ??
      (legacy
        ? legacyVideoSizes[`${parameters.resolution ?? "720P"}/${parameters.aspectRatio ?? "16:9"}`]
        : spec.defaultSize);
    if (!size || !spec.sizes.includes(size) || (parameters.size && legacy))
      issue ??= "请重新选择输出尺寸。";
    return { durations, durationSeconds, size, issue };
  }
  const resolutions = spec.resolutions ?? [spec.resolution];
  const resolution = parameters.resolution ?? spec.resolution;
  const aspectRatio = hasFirstFrame
    ? undefined
    : (parameters.aspectRatio ?? spec.defaultAspectRatio);
  if (parameters.size || !resolutions.includes(resolution)) issue ??= "请重新选择输出分辨率。";
  if (aspectRatio && !spec.aspectRatios.includes(aspectRatio)) issue ??= "请重新选择输出画幅。";
  return { durations, durationSeconds, resolutions, resolution, aspectRatio, issue };
}

/** 文本目录只声明文字输入，引用图片不会发给文本模型。 */
export const canvasPromptModelSchema = canvasModelSnapshotSchema.extend({
  action: z.literal("optimize-prompt"),
  parameters: z.object({ defaults: canvasPromptParametersSchema }).strict(),
  input: z.tuple([z.literal("text")]),
});
export type CanvasPromptModel = z.infer<typeof canvasPromptModelSchema>;
export const listCanvasModelsResponseSchema = z
  .object({
    imageModels: z.array(canvasImageModelSchema),
    videoModels: z.array(canvasVideoModelSchema),
    promptModels: z.array(canvasPromptModelSchema),
  })
  .strict();
export type ListCanvasModelsResponse = z.infer<typeof listCanvasModelsResponseSchema>;

/** 调用结论独立于候选；失败或未知可以同时带有已读取的部分产物。 */
export const canvasCallConclusionSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("completed"), resultCode: z.null(), message: z.null() }).strict(),
  z
    .object({
      status: z.literal("failed"),
      resultCode: z.enum([
        "UPSTREAM_REJECTED",
        "INVALID_OUTPUT",
        "NO_OUTPUT",
        "DOWNLOAD_FAILED",
        "REFERENCE_MISMATCH",
      ]),
      message: z.string().max(300),
    })
    .strict(),
  z
    .object({
      status: z.literal("unknown"),
      resultCode: z.literal("OUTCOME_UNKNOWN"),
      message: z.string().max(300),
    })
    .strict(),
  z
    .object({
      status: z.literal("cancelled"),
      resultCode: z.literal("CANCELLED"),
      message: z.string().max(300),
    })
    .strict(),
]);
export type CanvasCallConclusion = z.infer<typeof canvasCallConclusionSchema>;
