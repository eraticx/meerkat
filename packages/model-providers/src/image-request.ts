import { agnesImageStrategy } from "./agnes-images.js";
import { openAIImageStrategy } from "./openai-images.js";
import {
  ImageProviderError,
  type ImageProviderAdapter,
  type ImageProviderKind,
  type ImageProviderStrategy,
} from "./image-provider-types.js";

/** 依照有效模型规格统一校验，再交由供应商映射具体请求。 */
function createAdapter(
  provider: ImageProviderKind,
  { resolveOutput, ...strategy }: ImageProviderStrategy,
): ImageProviderAdapter {
  return {
    ...strategy,
    resolveRequest: (input) => {
      const { model, operation, aspectRatio, resolution, pixelSize, quality } = input;
      if (model.provider !== provider)
        throw new ImageProviderError("INVALID_REQUEST", "图片模型规格与服务商不匹配。");
      if (!model.imageCapabilities.includes(operation))
        throw new ImageProviderError(
          "INVALID_REQUEST",
          "所选图片模型不支持本次操作，请检查模型能力配置。",
        );
      const pixelOptions =
        pixelSize === undefined ? undefined : strategy.resolvePixelSize(model, pixelSize);
      if (!pixelOptions) {
        if (aspectRatio !== undefined && !model.aspectRatios.includes(aspectRatio))
          throw new ImageProviderError("INVALID_REQUEST", "所选图片模型不支持本次画面比例。");
        if (resolution !== undefined && !model.resolutions.includes(resolution))
          throw new ImageProviderError("INVALID_REQUEST", "所选图片模型不支持本次分辨率档位。");
      }
      if (quality !== undefined && !model.qualities?.includes(quality))
        throw new ImageProviderError("INVALID_REQUEST", "当前模型不支持所选清晰度，请重新选择。");
      const { protocol, outputOptions } = resolveOutput({
        model,
        operation,
        quality,
        ...(pixelOptions ? {} : { aspectRatio, resolution }),
      });
      return Object.freeze({
        provider,
        modelId: model.modelId,
        ...(model.profileId ? { profileId: model.profileId } : {}),
        operation,
        protocol,
        outputOptions: Object.freeze({ ...outputOptions, ...pixelOptions }),
      });
    },
  };
}

const adapters: Record<ImageProviderKind, ImageProviderAdapter> = {
  agnes: createAdapter("agnes", agnesImageStrategy),
  openai: createAdapter("openai", openAIImageStrategy),
};

/**
 * 选择内置图片适配器。配置 ID 和凭证由业务层解析。
 * @param provider 显式配置的图片服务商类型。
 * @returns 提供模型目录、参数解析和请求准备的适配器。
 */
export function getImageProviderAdapter(provider: ImageProviderKind): ImageProviderAdapter {
  return adapters[provider];
}
