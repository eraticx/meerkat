import { canvasExecutionMetadataSchema, type CanvasExecution } from "@meerkat/protocol";
import { z } from "zod";

/** Backend 私有的续查事实，供恢复时验证原任务和连接。 */
export const canvasStoredVideoTaskSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u),
    taskId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,256}$/u)
      .optional(),
    connectionFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict();
export type CanvasStoredVideoTask = z.infer<typeof canvasStoredVideoTaskSchema>;

const storedMetadataSchema = canvasExecutionMetadataSchema.extend({
  videoTask: canvasStoredVideoTaskSchema.optional(),
});
export type CanvasStoredExecutionMetadata = z.infer<typeof storedMetadataSchema>;
const publicMetadataSchema = canvasExecutionMetadataSchema.strip();

/** 解析持久化 JSON，凭证比对字段留在 Backend。 */
export function parseCanvasStoredMetadata(metadata: string): CanvasStoredExecutionMetadata {
  return storedMetadataSchema.parse(JSON.parse(metadata) as unknown);
}

/** 按协议选择公开字段，移除私有视频任务回执。 */
export function publicCanvasExecutionMetadata(metadata: string): CanvasExecution["metadata"] {
  return publicMetadataSchema.parse(parseCanvasStoredMetadata(metadata));
}
