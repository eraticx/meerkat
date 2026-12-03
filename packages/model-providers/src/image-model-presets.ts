import type { ImageModelIdentity, ImageModelPreset } from "./image-provider-types.js";

/** 表示显式关联的图片规格不属于服务商，或与实际模型冲突。 */
export class InvalidImageModelProfileError extends Error {}

/**
 * 按模型 ID 或显式映射选取内置图片规格，用于校验参数并保留实际请求 ID。
 * @param presets 当前服务商的内置规格。
 * @param input 实际模型 ID 与显式映射；模型 ID 可带命名空间。
 * @returns 匹配的预设。无关联且找不到对应预设时返回 undefined。
 * @throws {InvalidImageModelProfileError} 映射不存在或与已知模型不符时拒绝。
 */
export function resolveImageModelPreset(
  presets: readonly ImageModelPreset[],
  { modelId, profileId }: ImageModelIdentity,
): ImageModelPreset | undefined {
  const name = modelId.trim().split("/").at(-1);
  const direct = presets.find((preset) => preset.modelId === name);
  if (!profileId) return direct;
  const linked = presets.find((preset) => preset.modelId === profileId);
  if (!linked || (direct && direct.modelId !== linked.modelId))
    throw new InvalidImageModelProfileError("图片模型规格与服务商或模型不匹配。");
  return linked;
}
