import {
  resolveCanvasImageSize,
  type CanvasImageGeneration,
  type CanvasImageModel,
} from "@meerkat/protocol";

/**
 * 基于当前草稿、模型和操作解析结果检查图片请求的提交条件。
 * @param generation 当前生成草稿，null 表示节点仅管理现有图片。
 * @param model 与草稿配置身份匹配的目录项；undefined 表示未选择或已不可用。
 * @param operationIssue 共享操作解析给出的阻塞提示。
 * @returns 首项阻塞原因。返回 null 时可提交给后端检查图片文件和服务商限制。
 */
export function canvasImageGenerationIssue(
  generation: CanvasImageGeneration | null,
  model: CanvasImageModel | undefined,
  operationIssue: string | null,
): string | null {
  if (!generation) return "此节点没有生成草稿，可在更多设置中管理当前图片。";
  const configuration = generation.actions["generate-image"];
  if (!configuration.model.providerId || !configuration.model.modelConfigId)
    return "请选择图片模型。";
  if (!model) return "原图片模型配置已不可用，请重新选择，原参数和引用已保留。";
  if (operationIssue) return operationIssue;
  const { aspectRatio, resolution, quality } = configuration.parameters;
  const outputSize = resolveCanvasImageSize(configuration.parameters, model.parameters);
  if (outputSize.issue) return outputSize.issue;
  if (
    outputSize.size === null &&
    ((aspectRatio && !model.parameters.aspectRatios.includes(aspectRatio)) ||
      (resolution && !model.parameters.resolutions.includes(resolution)))
  ) {
    return "当前比例或分辨率与模型不兼容。请选择支持的规格，或将该项设为模型默认。";
  }
  if (quality !== undefined && !model.parameters.qualities?.includes(quality))
    return "当前模型不支持所选清晰度，请重新选择。";
  if (
    !generation.prompt.segments.some(
      (segment) => segment.type === "reference" || segment.text.trim().length > 0,
    )
  )
    return "请先描述希望生成或修改的画面。";
  return null;
}
