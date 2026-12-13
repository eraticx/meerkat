import type { ImageModelDescription, VideoModelDescription } from "@meerkat/model-providers";
import {
  canvasModelSelectionSchema,
  canvasVideoModelSchema,
  type CanvasImageModel,
  type CanvasModelSelection,
  type CanvasModelSnapshot,
  type CanvasPromptModel,
  type CanvasVideoModel,
  type ListCanvasModelsResponse,
  type ModelProvider,
  type ModelProviderModel,
} from "@meerkat/protocol";

import type { ModelProviderService } from "../model/configure.js";
import { describeConfiguredImageModel } from "../model/image-configuration.js";
import { describeConfiguredVideoModel } from "../model/video-configuration.js";
import { ApiServiceError } from "../server/errors.js";

export const CANVAS_IMAGE_MAX_INPUTS = 16;
export const CANVAS_IMAGE_INPUT_BYTES = 20 * 1024 * 1024;
export const CANVAS_IMAGE_OUTPUT_BYTES = 24 * 1024 * 1024;

/**
 * 从同次读取的提供商与配置生成历史身份，不包含连接地址、凭证或生成参数。
 * @returns 只读模型快照；实际 modelId 与稳定 modelConfigId 分别保留。
 */
export function canvasModelSnapshot(
  provider: Pick<ModelProvider, "id" | "name">,
  model: ModelProviderModel,
): CanvasModelSnapshot {
  return Object.freeze({
    providerId: provider.id,
    modelConfigId: model.id,
    modelId: model.modelId,
    endpointType: model.endpointType,
    providerName: provider.name,
    modelName: model.label,
  });
}

/**
 * 按配置 ID 捕获一次提供商快照，供本次调用与历史共同使用。
 * @param providers - 当前模型配置服务；只读取一次指定提供商。
 * @param selection - providerId 与 modelConfigId，不接受外部模型名代替配置 ID。
 * @returns 脱离全局可变配置的后端快照；其中凭证只能存在于本次调用上下文。
 * @throws {ApiServiceError} 身份非法、模型删除或禁用时拒绝，不按同名模型回退。
 */
export function captureCanvasModel(
  providers: ModelProviderService,
  selection: CanvasModelSelection,
) {
  if (!canvasModelSelectionSchema.safeParse(selection).success)
    throw new ApiServiceError("INVALID_REQUEST", "画布模型配置身份无效。");
  const provider = structuredClone(providers.getProvider(selection.providerId));
  const configured = provider?.models.find((model) => model.id === selection.modelConfigId);
  if (!provider?.enabled || !configured?.enabled)
    throw new ApiServiceError("MODEL_NOT_FOUND", "所选模型配置不存在或已被禁用，请重新选择。");
  return { provider, configured, model: canvasModelSnapshot(provider, configured) };
}

/**
 * 描述配置实际允许的图片操作和本地限制，不推测上游网关的真实能力。
 * @param provider - 提供商公开配置；无需读取凭证。
 * @param configured - 该提供商拥有的模型配置，不按实际模型名合并。
 * @returns 画布目录项及其底层规格，供模型列表和本次调用准备共用。不可用的配置返回 null。
 */
export function describeCanvasImageModel(
  provider: ModelProvider,
  configured: ModelProviderModel,
): { catalog: CanvasImageModel; description: ImageModelDescription } | null {
  if (
    !provider.enabled ||
    provider.type !== "image" ||
    !provider.imageProvider ||
    !configured.enabled ||
    configured.type !== "image" ||
    configured.endpointType !== "openai-images"
  )
    return null;
  const description = describeConfiguredImageModel(provider.imageProvider, configured);
  if (!description?.imageCapabilities.length) return null;
  const { limits } = description;
  const inheritsSizes = !configured.imageSizes?.length;
  const sizes = inheritsSizes ? description.defaultCanvasSizes : configured.imageSizes;
  const maxInputImages = Math.min(
    CANVAS_IMAGE_MAX_INPUTS,
    limits.maxInputImages ?? CANVAS_IMAGE_MAX_INPUTS,
  );
  const maxInputBytes = Math.min(CANVAS_IMAGE_INPUT_BYTES, limits.maxInputBytes ?? Infinity);
  return {
    description,
    catalog: {
      ...canvasModelSnapshot(provider, configured),
      action: "generate-image",
      operations: [...description.imageCapabilities],
      parameters: {
        aspectRatios: [...description.aspectRatios],
        resolutions: [...description.resolutions],
        ...(description.qualities ? { qualities: [...description.qualities] } : {}),
        ...(sizes?.length ? { sizes: [...sizes] } : {}),
        ...(inheritsSizes && description.legacySizesByAspectRatio
          ? { legacySizesByAspectRatio: description.legacySizesByAspectRatio }
          : {}),
        defaults: description.defaults,
        defaultSource: description.defaultSource,
      },
      limits: {
        maxInputImages,
        maxInputBytes,
        maxOutputBytes: CANVAS_IMAGE_OUTPUT_BYTES,
        requestedCount: 1,
        maxReturnedImages: 4,
        maxPromptCharacters: limits.maxPromptCharacters,
        mediaTypes: [...limits.mediaTypes],
        squareInputOnly: limits.squareInputOnly,
        inputBytesExclusive: limits.inputBytesExclusive && maxInputBytes === limits.maxInputBytes,
        providerConstraintsVerified: false,
      },
    },
  };
}

/** 从所选供应商取视频规格，供预检及目录投影共用。 */
export function describeCanvasVideoModel(
  provider: ModelProvider,
  model: ModelProviderModel,
): VideoModelDescription | undefined {
  if (
    !provider.enabled ||
    !provider.credential.hasApiKey ||
    provider.type !== "video" ||
    !model.enabled ||
    model.type !== "video"
  )
    return undefined;
  return describeConfiguredVideoModel(provider.videoProvider, model);
}

/**
 * 只读取已启用的配置目录；不创建 Session、注册模型或发送网络请求。
 * @param providers - 当前配置服务，目录不包含凭证。
 * @returns 按操作返回可用模型列表及稳定配置身份。
 */
export function listCanvasModels(providers: ModelProviderService): ListCanvasModelsResponse {
  const imageModels: CanvasImageModel[] = [];
  const videoModels: CanvasVideoModel[] = [];
  const promptModels: CanvasPromptModel[] = [];
  for (const provider of providers.listProviders()) {
    if (!provider.enabled) continue;
    for (const configured of provider.models) {
      if (!configured.enabled) continue;
      const image = describeCanvasImageModel(provider, configured);
      if (image) imageModels.push(image.catalog);
      const video = describeCanvasVideoModel(provider, configured);
      if (video)
        videoModels.push(
          canvasVideoModelSchema.parse({
            ...canvasModelSnapshot(provider, configured),
            action: "generate-video",
            specification: video,
          }),
        );
      if (provider.type === "chat" && configured.type === "chat") {
        promptModels.push({
          ...canvasModelSnapshot(provider, configured),
          action: "optimize-prompt",
          parameters: { defaults: {} },
          input: ["text"],
        });
      }
    }
  }
  return { imageModels, videoModels, promptModels };
}
