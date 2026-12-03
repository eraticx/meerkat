import { z } from "zod";

/** 图片操作表示创作意图；具体 HTTP 接口和来源编码由服务商适配决定。 */
export const imageOperationSchema = z.enum(["text-to-image", "image-to-image", "image-edit"]);
export type ImageOperation = z.infer<typeof imageOperationSchema>;

/** 设置页可读取暂时没有有效能力的旧配置，供用户修正。 */
export const effectiveImageCapabilitiesSchema = z
  .array(imageOperationSchema)
  .max(3)
  .refine((values) => new Set(values).size === values.length, "图片能力不能重复。");

/** 模型能力声明和可用模型目录至少包含一项操作。 */
export const imageCapabilitiesSchema = effectiveImageCapabilitiesSchema.min(1);
