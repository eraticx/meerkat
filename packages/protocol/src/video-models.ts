import { z } from "zod";

/** Agnes 视频设置的默认 API 根地址。 */
export const AGNES_VIDEO_BASE_URL = "https://apihub.agnes-ai.com/v1";
/** MiniMax H3 视频设置的默认 API 根地址。 */
export const MINIMAX_VIDEO_BASE_URL = "https://api.minimax.io/v2";
/** MX-AI 视频设置的默认 API 根地址。 */
export const MX_AI_VIDEO_BASE_URL = "https://mxzzz.xyz/v1";

/** 视频供应商在提供商级别选择，同一连接下的模型共享适配器。 */
export const videoProviderSchema = z.enum(["agnes", "minimax", "mx-ai"]);
export type VideoProvider = z.infer<typeof videoProviderSchema>;

/** 画布操作描述输入语义，供应商各自映射请求模式。 */
export const videoOperationSchema = z.enum(["text-to-video", "first-frame-to-video"]);
export const videoModelAspectRatioSchema = z.enum(["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"]);
export const videoResolutionSchema = z.enum(["480P", "720P", "768P", "1080P", "2K"]);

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
