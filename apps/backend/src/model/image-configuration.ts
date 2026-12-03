import {
  getImageProviderAdapter,
  InvalidImageModelProfileError,
  type ImageModelDescription,
} from "@meerkat/model-providers";
import type { ImageOperation, ImageProvider } from "@meerkat/protocol";

/**
 * 从供应商规格计算已配置模型的有效能力，不扩展用户保存的声明。
 * @param provider 显式选择的图片服务商。
 * @param model 已保存或从设置投影读取的模型身份、映射和能力。
 * @returns 可用于目录和调用校验的规格；服务商缺失或关联失效时返回 undefined。
 */
export function describeConfiguredImageModel(
  provider: ImageProvider | undefined,
  model: {
    modelId: string;
    imageProfileId?: string | undefined;
    imageCapabilities?: readonly ImageOperation[] | undefined;
  },
): ImageModelDescription | undefined {
  if (!provider) return undefined;
  try {
    const description = getImageProviderAdapter(provider).describeModel({
      modelId: model.modelId,
      profileId: model.imageProfileId,
    });
    return {
      ...description,
      imageCapabilities: (model.imageCapabilities ?? []).filter((operation) =>
        description.imageCapabilities.includes(operation),
      ),
    };
  } catch (error) {
    if (error instanceof InvalidImageModelProfileError) return undefined;
    throw error;
  }
}
