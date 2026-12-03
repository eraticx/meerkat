import type { ImageContent } from "@earendil-works/pi-ai";
import {
  canvasMediaResultContentSchema,
  imageMediaTypeSchema,
  type CanvasDefinition,
  type CanvasNode,
  type CanvasReference,
  type VideoAsset,
} from "@meerkat/protocol";
import { validateImageBytes } from "../image-generation/image-bytes.js";
import type { VideoAssetStore } from "../project/video-asset-store.js";
import { ApiServiceError } from "../server/errors.js";
import type { CanvasExecutionRepository as ExecutionRepository } from "./execution-repository.js";

/** 按 action 和节点类型核对媒体结果归属，再解析正文中的素材身份。 */
function mediaResultAssetId(
  repository: ExecutionRepository,
  workflowId: string,
  resultId: string,
  nodeType: "image" | "video",
  nodeId?: string,
): string {
  const record = repository.result(resultId);
  if (
    !record ||
    record.execution.workflowId !== workflowId ||
    record.execution.nodeType !== nodeType ||
    record.execution.action !== (nodeType === "image" ? "generate-image" : "generate-video") ||
    record.result.status !== "available" ||
    !record.result.content ||
    (nodeId !== undefined && record.execution.nodeId !== nodeId)
  )
    throw new ApiServiceError("INVALID_REQUEST", "所选候选与画布、媒体类型或目标节点不匹配。");
  try {
    return canvasMediaResultContentSchema.parse(JSON.parse(record.result.content) as unknown)
      .assetId;
  } catch {
    throw new ApiServiceError("STORAGE_CONSISTENCY_ERROR", "媒体候选文件引用已损坏。");
  }
}

/** 获取同一画布已发布图片的素材 ID，用于固定图片引用。 */
export function imageResultAssetId(
  repository: ExecutionRepository,
  workflowId: string,
  resultId: string,
): string {
  return mediaResultAssetId(repository, workflowId, resultId, "image");
}

/** 当前内容只有一个明确来源，空节点保持空内容。 */
export function currentMediaAssetId(
  repository: ExecutionRepository,
  workflowId: string,
  node: CanvasNode,
): string | null {
  if (node.nodeType !== "image" && node.nodeType !== "video") return null;
  return (
    node.config.content?.assetId ??
    (node.selectedResultId
      ? mediaResultAssetId(
          repository,
          workflowId,
          node.selectedResultId,
          node.nodeType,
          node.nodeId,
        )
      : null)
  );
}

/** 解析固定图片或图片节点输出。来源为空时返回 null。 */
export function referenceImageAssetId(
  repository: ExecutionRepository,
  workflowId: string,
  definition: CanvasDefinition,
  reference: CanvasReference,
): string | null {
  const { source } = reference;
  if (source.kind === "asset") return source.assetId;
  if (source.kind === "result") return imageResultAssetId(repository, workflowId, source.resultId);
  const node = definition.nodes.find((item) => item.nodeId === source.nodeId);
  return node?.nodeType === "image" ? currentMediaAssetId(repository, workflowId, node) : null;
}

/** 校验图片容器并保留原字节，供首帧或项目资源读取。 */
export async function readCanvasImage(store: VideoAssetStore, root: string, assetId: string) {
  const { asset, data } = await store.get(root, assetId);
  if (!imageMediaTypeSchema.safeParse(asset.mediaType).success)
    throw new ApiServiceError("INVALID_REQUEST", "此素材不是图片。");
  const image: ImageContent = {
    type: "image",
    data: data.toString("base64"),
    mimeType: asset.mediaType,
  };
  try {
    const dimensions = validateImageBytes(image, 24 * 1024 * 1024);
    return { asset, data, image, dimensions };
  } catch {
    throw new ApiServiceError("INVALID_REQUEST", "项目图片已损坏或内容与格式不符。");
  }
}

/** 根据节点类型校验当前素材，视频以已发布 MP4 的容器与元数据为准。 */
export async function validateCanvasMedia(
  store: VideoAssetStore,
  root: string,
  assetId: string,
  type: "image" | "video",
): Promise<void> {
  if (type === "image") await readCanvasImage(store, root, assetId);
  else await store.getVideo(root, assetId);
}

/** 校验实际图片字节与元数据，返回现有图片模型需要的输入。 */
export async function loadCanvasImage(
  store: VideoAssetStore,
  root: string,
  assetId: string,
): Promise<{ asset: VideoAsset; image: ImageContent }> {
  const { asset, image } = await readCanvasImage(store, root, assetId);
  return { asset, image };
}

/** 保存或重绑前核验所有当前内容、固定素材及候选的归属和真实文件，不隐式转换来源。 */
export async function validateCanvasContent(
  repository: ExecutionRepository,
  store: VideoAssetStore,
  workflowId: string,
  root: string,
  definition: CanvasDefinition,
): Promise<void> {
  const ids = new Set<string>();
  for (const node of definition.nodes) {
    if (node.nodeType !== "image" && node.nodeType !== "video") continue;
    const id = currentMediaAssetId(repository, workflowId, node);
    if (id) {
      if (node.nodeType === "image") ids.add(id);
      else await validateCanvasMedia(store, root, id, "video");
    }
  }
  for (const reference of definition.references) {
    if (reference.source.kind === "asset") ids.add(reference.source.assetId);
    if (reference.source.kind === "result")
      ids.add(imageResultAssetId(repository, workflowId, reference.source.resultId));
  }
  for (const id of ids) await loadCanvasImage(store, root, id);
}
