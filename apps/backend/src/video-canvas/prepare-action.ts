import type { CanvasAction } from "@meerkat/protocol";
import { ApiServiceError } from "../server/errors.js";
import { loadCanvasImage, referenceImageAssetId } from "./content.js";
import type { CanvasImageModelService, PreparedCanvasImageCall } from "./image-model-service.js";
import type { CanvasPromptOptimizer, PreparedCanvasPromptCall } from "./prompt-optimizer.js";
import type { CanvasVideoModelService, PreparedCanvasVideoCall } from "./video-model-service.js";
import type { CanvasWorkspace } from "./workspace.js";
import type { CanvasDefinitionRecord } from "./definition-repository.js";

/** 调用句柄在当前进程持有，并提供写入执行记录的模型快照。 */
export type PreparedCanvasAction =
  | { action: "generate-image"; call: PreparedCanvasImageCall }
  | { action: "generate-video"; call: PreparedCanvasVideoCall }
  | { action: "optimize-prompt"; call: PreparedCanvasPromptCall };

/** 在接收执行前校验指定 action 的模型及实际输入，返回对应调用句柄。 */
export async function prepareCanvasAction(
  workspace: CanvasWorkspace,
  images: CanvasImageModelService,
  prompts: CanvasPromptOptimizer,
  videos: CanvasVideoModelService,
  value: CanvasDefinitionRecord,
  root: string,
  nodeId: string,
  action: CanvasAction,
): Promise<PreparedCanvasAction> {
  const node = value.definition.nodes.find((item) => item.nodeId === nodeId);
  if (action === "generate-video") {
    if (node?.nodeType !== "video" || !node.config.generation)
      throw new ApiServiceError("INVALID_REQUEST", "请选择有生成草稿的视频节点。");
    const reference = value.definition.references.find(
      (item) => item.targetNodeId === nodeId && item.usage === "first-frame",
    );
    const assetId = reference
      ? referenceImageAssetId(workspace.records, value.workflowId, value.definition, reference)
      : null;
    if (reference && !assetId)
      throw new ApiServiceError("INVALID_REQUEST", "请先为首帧引用提供可用的 PNG 图片。");
    return {
      action,
      call: await videos.prepareCall(workspace, root, node.config.generation, assetId),
    };
  }
  if (node?.nodeType !== "image" || !node.config.generation)
    throw new ApiServiceError("INVALID_REQUEST", "请选择有生成草稿的图片节点。");
  const generation = node.config.generation;
  const selected = generation.actions[action].model;
  if (!selected.providerId || !selected.modelConfigId)
    throw new ApiServiceError("MODEL_NOT_FOUND", "请为本次操作单独选择已启用的模型配置。");
  const model = { providerId: selected.providerId, modelConfigId: selected.modelConfigId };
  if (action === "optimize-prompt") {
    const call = prompts.prepareCall({
      model,
      prompt: generation.prompt,
      parameters: generation.actions["optimize-prompt"].parameters,
    });
    return { action, call };
  }
  const references = value.definition.references
    .filter((reference) => reference.targetNodeId === nodeId)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const configuration = generation.actions["generate-image"];
  const prompt = generation.prompt.segments
    .map((segment) =>
      segment.type === "text"
        ? segment.text
        : `参考图片 ${references.findIndex((reference) => reference.id === segment.referenceId) + 1}`,
    )
    .join("");
  const call = await images.prepareCall({
    model,
    prompt,
    inputImageCount: references.length,
    parameters: configuration.parameters,
    loadImages: async () => {
      const loaded = [];
      for (const reference of references) {
        const assetId = referenceImageAssetId(
          workspace.records,
          value.workflowId,
          value.definition,
          reference,
        );
        if (!assetId)
          throw new ApiServiceError(
            "INVALID_REQUEST",
            "上游图片尚未设置可用当前内容，请先导入或明确选择候选。",
          );
        loaded.push((await loadCanvasImage(workspace.assets, root, assetId)).image);
      }
      return loaded;
    },
  });
  return { action, call };
}
