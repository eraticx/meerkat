import { z } from "zod";

/** MiniMax H3 视频设置的默认 API 根地址。 */
export const MINIMAX_H3_VIDEO_BASE_URL = "https://api.minimax.io/v2";

/** 兼容旧提供商的默认协议标记。实际请求始终按模型端点选择。 */
export const videoProviderSchema = z.enum(["openai", "minimax-h3"]);
export type VideoProvider = z.infer<typeof videoProviderSchema>;

/** 画布操作描述输入语义，供应商各自映射请求模式。 */
export const videoOperationSchema = z.enum(["text-to-video", "first-frame-to-video"]);
export const videoModelAspectRatioSchema = z.enum(["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"]);
export const videoResolutionSchema = z.enum(["480P", "720P", "768P", "1080P", "2K"]);

/** 标准 size 的候选值，只有模型选中的子集可提交。 */
export const videoPixelSizeSchema = z.enum([
  "1280x720",
  "720x1280",
  "1792x1024",
  "1024x1792",
  "1920x1080",
  "1080x1920",
  "1024x1024",
]);
export type VideoPixelSize = z.infer<typeof videoPixelSizeSchema>;
export type VideoOperation = z.infer<typeof videoOperationSchema>;
export type VideoModelAspectRatio = z.infer<typeof videoModelAspectRatioSchema>;
export type VideoResolution = z.infer<typeof videoResolutionSchema>;

function uniqueChoices<T extends z.ZodType>(item: T, limit: number) {
  return z
    .array(item)
    .min(1)
    .max(limit)
    .refine((values) => new Set(values).size === values.length, "选项不能重复。");
}

const seconds = z.int().min(1).max(30);
const videoChoices = {
  operations: uniqueChoices(videoOperationSchema, videoOperationSchema.options.length),
  durations: uniqueChoices(seconds, 30),
  defaultDuration: seconds,
};
const sizeOptions = z
  .object({
    ...videoChoices,
    format: z.literal("seconds-size"),
    sizes: uniqueChoices(videoPixelSizeSchema, videoPixelSizeSchema.options.length),
    defaultSize: videoPixelSizeSchema,
  })
  .strict()
  .refine((value) => value.sizes.includes(value.defaultSize), {
    path: ["defaultSize"],
    message: "默认尺寸须在可用尺寸中。",
  });
const resolutionOptions = z
  .object({
    ...videoChoices,
    format: z.literal("duration-resolution"),
    resolutions: uniqueChoices(videoResolutionSchema, videoResolutionSchema.options.length),
    resolution: videoResolutionSchema,
    aspectRatios: uniqueChoices(
      videoModelAspectRatioSchema,
      videoModelAspectRatioSchema.options.length,
    ),
    defaultAspectRatio: videoModelAspectRatioSchema,
  })
  .strict()
  .refine((value) => value.resolutions.includes(value.resolution), {
    path: ["resolution"],
    message: "默认分辨率须在可用分辨率中。",
  })
  .refine((value) => value.aspectRatios.includes(value.defaultAspectRatio), {
    path: ["defaultAspectRatio"],
    message: "默认画幅须在可用画幅中。",
  });

/** /videos 模型声明可用操作、离散时长及互斥的输出参数。 */
export const videoOptionsSchema = z
  .discriminatedUnion("format", [sizeOptions, resolutionOptions])
  .refine((value) => value.durations.includes(value.defaultDuration), {
    path: ["defaultDuration"],
    message: "默认时长须在可用时长中。",
  });
export type VideoOptions = z.infer<typeof videoOptionsSchema>;

/** 按提交格式创建独立的表单初值。未设置参数的旧 /videos 模型沿用标准格式。 */
export function defaultVideoOptions(format: VideoOptions["format"] = "seconds-size"): VideoOptions {
  const operations = [...videoOperationSchema.options];
  return format === "seconds-size"
    ? {
        format,
        operations,
        durations: [4, 8, 12],
        defaultDuration: 4,
        sizes: ["1280x720", "720x1280", "1792x1024", "1024x1792"],
        defaultSize: "1280x720",
      }
    : {
        format,
        operations,
        durations: Array.from({ length: 12 }, (_, index) => index + 4),
        defaultDuration: 5,
        aspectRatios: [...videoModelAspectRatioSchema.options],
        defaultAspectRatio: "16:9",
        resolutions: ["480P", "720P", "768P", "1080P"],
        resolution: "720P",
      };
}

/** 适配器提供的只读规格，供模型设置和画布目录共用。 */
export const videoModelPresetSchema = z
  .object({
    modelId: z.string().min(1).max(200),
    name: z.string().min(1).max(200),
    operations: z.array(videoOperationSchema).min(1),
    durationSeconds: z
      .object({ min: z.int().positive(), max: z.int().positive(), default: z.int().positive() })
      .strict(),
    /** 画幅选项用于文生视频。首帧模式由输入图确定画幅。 */
    aspectRatios: z.array(videoModelAspectRatioSchema).min(1),
    defaultAspectRatio: videoModelAspectRatioSchema,
    /** 默认分辨率。未提供可选列表时使用固定分辨率。 */
    resolution: videoResolutionSchema,
    resolutions: z.array(videoResolutionSchema).min(1).optional(),
    maxPromptCharacters: z.int().positive().optional(),
    firstFrame: z
      .object({
        mediaType: z.literal("image/png"),
        maxBytes: z.int().positive(),
        minDimension: z.int().positive(),
        maxDimension: z.int().positive(),
        /** 可用的输入宽高比范围，含边界。 */
        aspectRatio: z
          .object({ min: z.number().positive(), max: z.number().positive() })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type VideoModelPreset = z.infer<typeof videoModelPresetSchema>;

const { modelId, name, firstFrame, maxPromptCharacters } = videoModelPresetSchema.shape;
const videoIdentity = { modelId, name, firstFrame, maxPromptCharacters };

/** 画布展示已解析的模型规格，原生协议保留内置连续时长范围。 */
export const canvasVideoSpecificationSchema = z
  .discriminatedUnion("format", [
    sizeOptions.safeExtend(videoIdentity),
    resolutionOptions.safeExtend(videoIdentity),
    videoModelPresetSchema.extend({ format: z.literal("minimax-h3") }),
  ])
  .refine(
    (value) => value.format === "minimax-h3" || value.durations.includes(value.defaultDuration),
  );
export type CanvasVideoSpecification = z.infer<typeof canvasVideoSpecificationSchema>;
