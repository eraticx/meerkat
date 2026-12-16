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
export type VideoOperation = z.infer<typeof videoOperationSchema>;
export type VideoModelAspectRatio = z.infer<typeof videoModelAspectRatioSchema>;
export type VideoResolution = z.infer<typeof videoResolutionSchema>;

/** 单个时长取值上限，是否可用由上游接口决定。 */
export const MAX_VIDEO_DURATION_SECONDS = 60;
/** 单个模型最多可配置的时长选项数。 */
export const MAX_VIDEO_DURATION_CHOICES = 60;
/** 单个模型最多可配置的输出尺寸数。 */
export const MAX_VIDEO_SIZE_CHOICES = 32;

/** 输出尺寸采用 WIDTHxHEIGHT，宽高各 3–4 位正整数，与适配器发送格式一致。 */
export const videoPixelSizeSchema = z
  .string()
  .regex(/^[1-9]\d{2,3}x[1-9]\d{2,3}$/u, "请输入有效的像素宽高，例如 1280x720。");
export type VideoPixelSize = z.infer<typeof videoPixelSizeSchema>;

function uniqueChoices<T extends z.ZodType>(item: T, limit: number) {
  return z
    .array(item)
    .min(1)
    .max(limit)
    .refine((values) => new Set(values).size === values.length, "选项不能重复。");
}

const seconds = z.int().min(1).max(MAX_VIDEO_DURATION_SECONDS);
/** OpenAI Videos 使用秒数和像素尺寸；选项由设置页手动添加，默认项必须属于模型声明的可选值。 */
export const videoOptionsSchema = z
  .object({
    format: z.literal("seconds-size"),
    operations: uniqueChoices(videoOperationSchema, videoOperationSchema.options.length),
    durations: uniqueChoices(seconds, MAX_VIDEO_DURATION_CHOICES),
    defaultDuration: seconds,
    sizes: uniqueChoices(videoPixelSizeSchema, MAX_VIDEO_SIZE_CHOICES),
    defaultSize: videoPixelSizeSchema,
  })
  .strict()
  .refine((value) => value.sizes.includes(value.defaultSize), {
    path: ["defaultSize"],
    message: "默认尺寸须在可用尺寸中。",
  })
  .refine((value) => value.durations.includes(value.defaultDuration), {
    path: ["defaultDuration"],
    message: "默认时长须在可用时长中。",
  });
export type VideoOptions = z.infer<typeof videoOptionsSchema>;

/** 为新建及未指定参数的 /videos 模型返回独立的标准选项。 */
export function defaultVideoOptions(): VideoOptions {
  return {
    format: "seconds-size",
    operations: [...videoOperationSchema.options],
    durations: [4, 8, 12],
    defaultDuration: 4,
    sizes: ["1280x720", "720x1280", "1792x1024", "1024x1792"],
    defaultSize: "1280x720",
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
export const canvasVideoSpecificationSchema = z.discriminatedUnion("format", [
  videoOptionsSchema.safeExtend(videoIdentity),
  videoModelPresetSchema.extend({ format: z.literal("minimax-h3") }),
]);
export type CanvasVideoSpecification = z.infer<typeof canvasVideoSpecificationSchema>;
