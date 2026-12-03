import { z } from "zod";

/** 图片比例由模型能力进一步限制；视频项目继续使用独立的视频比例契约。 */
export const imageAspectRatioSchema = z.enum([
  "1:1",
  "3:4",
  "4:3",
  "16:9",
  "9:16",
  "2:3",
  "3:2",
  "21:9",
]);
export type ImageAspectRatio = z.infer<typeof imageAspectRatioSchema>;

/** Agnes 的原生输出档位，独立于画质参数。 */
export const imageResolutionSchema = z.enum(["1K", "2K", "3K", "4K"]);
export type ImageResolution = z.infer<typeof imageResolutionSchema>;

/** GPT Image 的渲染清晰度，可选值由当前模型限定。 */
export const imageQualitySchema = z.enum(["auto", "low", "medium", "high", "xhigh", "max"]);
export type ImageQuality = z.infer<typeof imageQualitySchema>;

/** 使用上游请求采用的宽高格式保存配置，模型规格另行校验。 */
export const imagePixelSizeSchema = z
  .string()
  .regex(/^[1-9]\d{0,8}x[1-9]\d{0,8}$/, "请输入有效的像素宽高，例如 1536×864。");

/** 单个图片模型最多可配置的输出尺寸数。 */
export const MAX_IMAGE_PIXEL_SIZES = 32;

/** 单个模型的有序尺寸列表，空数组表示使用原输出规格。 */
export const imagePixelSizesSchema = z
  .array(imagePixelSizeSchema)
  .max(MAX_IMAGE_PIXEL_SIZES, `最多可配置 ${MAX_IMAGE_PIXEL_SIZES} 个像素尺寸。`)
  .refine((sizes) => new Set(sizes).size === sizes.length, "请移除重复的像素尺寸。");

/**
 * 将用户输入或旧草稿的尺寸转成请求使用的格式。
 * @param input 由 x 或 × 分隔的宽高，可带空格。
 * @returns 规范化的像素尺寸，格式不符时返回 null。
 */
export function normalizeImagePixelSize(input: string): string | null {
  const size = input.trim().replace(/\s*[x×]\s*/i, "x");
  return imagePixelSizeSchema.safeParse(size).success ? size : null;
}

const AGNES_BASE_DIMENSIONS: Record<ImageAspectRatio, readonly [number, number]> = {
  "1:1": [1024, 1024],
  "3:4": [864, 1152],
  "4:3": [1152, 864],
  "16:9": [1312, 736],
  "9:16": [736, 1312],
  "2:3": [832, 1248],
  "3:2": [1248, 832],
  "21:9": [1568, 672],
};

/** 实际执行的非敏感快照；历史重试据此保持原请求协议和规格。 */
export const imageExecutionSnapshotSchema = z
  .object({
    version: z.literal(1),
    provider: z.enum(["agnes", "openai"]),
    protocol: z.enum(["agnes-generations-v1", "openai-generations-v1", "openai-edits-v1"]),
    profileId: z.string().min(1).max(200).optional(),
    outputOptions: z
      .object({
        size: z.string().min(1).max(50).optional(),
        ratio: imageAspectRatioSchema.optional(),
      })
      .strict(),
  })
  .strict();
export type ImageExecutionSnapshot = z.infer<typeof imageExecutionSnapshotSchema>;

/**
 * 读取 v1 历史快照对应的原生像素尺寸，用于复现当时的尺寸判断。
 * @param snapshot 已保存的实际协议与输出参数。
 * @returns 已知的宽高。缺少可识别的原生规格时返回 undefined。
 */
export function getImageExecutionDimensions(
  snapshot: ImageExecutionSnapshot,
): { width: number; height: number } | undefined {
  if (snapshot.protocol !== "agnes-generations-v1") return undefined;
  const { size, ratio = "1:1" } = snapshot.outputOptions;
  const resolution = imageResolutionSchema.safeParse(size);
  if (!resolution.success) return undefined;
  const [width, height] = AGNES_BASE_DIMENSIONS[ratio];
  const scale = Number(resolution.data[0]);
  return { width: width * scale, height: height * scale };
}
