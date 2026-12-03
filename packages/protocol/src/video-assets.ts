import { z } from "zod";

import { imageMediaTypeSchema } from "./attachments.js";
import { compactUuidSchema } from "./uuid.js";

/** 生成视频素材的最大字节数；素材存储按此上限校验 MP4。 */
export const MAX_GENERATED_VIDEO_BYTES = 128 * 1024 * 1024;

/** 项目素材允许的音频类型。 */
export const videoAudioMediaTypeSchema = z.enum([
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/mp4",
]);

/**
 * 项目自有素材引用；图片、音频与生成 MP4 独立持久化在项目目录。
 * 只描述素材元数据，不包含任何旧工作台的镜头或角色归属。
 */
export const videoAssetSchema = z
  .object({
    id: compactUuidSchema,
    fileName: z.string().min(1).max(255),
    mediaType: z.union([imageMediaTypeSchema, videoAudioMediaTypeSchema, z.literal("video/mp4")]),
    size: z.number().int().positive().max(MAX_GENERATED_VIDEO_BYTES),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  })
  .strict();
export type VideoAsset = z.infer<typeof videoAssetSchema>;
