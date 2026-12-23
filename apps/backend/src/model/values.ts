import {
  getChatModelThinking,
  getImageProviderAdapter,
  ImageProviderError,
  InvalidImageModelProfileError,
  InvalidModelParametersError,
  ModelCardNotFoundError,
  resolveCatalogModelConfiguration,
  resolveCustomModelConfiguration,
  type ImageModelDescription,
} from "@meerkat/model-providers";
import type {
  CreateModelProviderModelRequest,
  ModelProvider,
  ModelProviderCredentialDetail,
  ModelProviderDetail,
  ModelProviderModel,
  ModelEndpointType,
  ImageProvider,
  ImageOperation,
} from "@meerkat/protocol";

import { getModelProviderType, defaultVideoOptions, isChatModelEndpoint } from "@meerkat/protocol";
import type { MeerkatConfig } from "../storage/config.js";
import { describeConfiguredImageModel } from "./image-configuration.js";
import { describeConfiguredVideoModel } from "./video-configuration.js";

export type StoredProvider = MeerkatConfig["models"]["providers"][string];
export type StoredModel = StoredProvider["models"][string];

/** Signals that a card selection or its parameters cannot be persisted safely. */
export class InvalidStoredModelConfigurationError extends Error {}

/**
 * Converts one stored provider to its non-sensitive API representation.
 *
 * @param id - Stable provider UUID used by public routes.
 * @param provider - Validated v1 provider storage value.
 * @returns 已配置的媒体服务商及凭证存在状态。
 */
export function toModelProvider(id: string, provider: StoredProvider): ModelProvider {
  return {
    id,
    name: provider.name,
    type: provider.type,
    ...(provider.imageProvider !== undefined ? { imageProvider: provider.imageProvider } : {}),
    ...(provider.videoProvider !== undefined ? { videoProvider: provider.videoProvider } : {}),
    credential: toPublicCredential(provider.credential),
    models: toModelProviderModels(provider.models, provider.imageProvider),
    enabled: provider.enabled,
  };
}

/**
 * Converts one stored provider to the sensitive representation used by its edit form.
 *
 * @param id - Stable provider UUID used by public routes.
 * @param provider - Validated v1 provider storage value.
 * @returns 已配置的媒体服务商及编辑连接所需的凭证。
 */
export function toModelProviderDetail(id: string, provider: StoredProvider): ModelProviderDetail {
  return {
    id,
    name: provider.name,
    type: provider.type,
    ...(provider.imageProvider !== undefined ? { imageProvider: provider.imageProvider } : {}),
    ...(provider.videoProvider !== undefined ? { videoProvider: provider.videoProvider } : {}),
    credential: toCredentialDetail(provider.credential),
    models: toModelProviderModels(provider.models, provider.imageProvider),
    enabled: provider.enabled,
  };
}

/**
 * Returns configured models in persisted insertion order.
 *
 * @param models - Configured-ID-keyed model storage record.
 * @param imageProvider - 所属图片服务商，决定对外返回的有效图片能力。
 * @returns Public model values with effective image capabilities and persisted thinking settings.
 */
export function toModelProviderModels(
  models: StoredProvider["models"],
  imageProvider?: ImageProvider,
): ModelProviderModel[] {
  return Object.entries(models).map(([id, model]) => {
    const reasoning = model.thinkingLevels.some((level) => level !== "off");
    // 已保存的 GPT Image 2.6 兼容旧版自动生成的显示名。
    const usesLegacyImageLabel =
      model.endpointType === "openai-images" &&
      model.modelId === "gpt-image-2.6" &&
      model.label === "GPT Image 2.6 (Gateway Alias)";
    return {
      id,
      endpointType: model.endpointType,
      type: getModelProviderType(model.endpointType),
      source: model.source,
      ...(model.source === "catalog" ? { cardId: model.cardId } : {}),
      modelId: model.modelId,
      label: usesLegacyImageLabel ? "GPT Image 2.6" : model.label,
      ...(model.contextLength ? { contextLength: model.contextLength } : {}),
      ...(model.outputLength ? { outputLength: model.outputLength } : {}),
      capabilities: [...model.capabilities, ...(reasoning ? ["reasoning" as const] : [])],
      thinkingLevels: model.thinkingLevels,
      ...(model.defaultThinkingLevel !== undefined
        ? { defaultThinkingLevel: model.defaultThinkingLevel }
        : {}),
      ...(model.thinkingMode ? { thinkingMode: model.thinkingMode } : {}),
      parameters: model.parameters,
      ...(model.endpointType === "openai-images"
        ? {
            imageCapabilities: [
              ...(describeConfiguredImageModel(imageProvider, model)?.imageCapabilities ?? []),
            ],
            ...(model.imageProfileId ? { imageProfileId: model.imageProfileId } : {}),
            ...(model.imageSizes?.length ? { imageSizes: [...model.imageSizes] } : {}),
          }
        : {}),
      ...(model.videoProfileId ? { videoProfileId: model.videoProfileId } : {}),
      ...(model.endpointType === "openai-videos"
        ? { videoOptions: model.videoOptions ?? defaultVideoOptions() }
        : {}),
      enabled: model.enabled,
    };
  });
}

/**
 * Resolves and validates endpoint-specific parameters into the durable v1 storage shape.
 *
 * @param provider - The shared connection and selected media adapters.
 * @param request - Validated model values with an explicit or derived endpoint.
 * @param currentModel - Existing model whose omitted settings may be preserved.
 * @returns A normalized model snapshot accepted by the v1 config schema.
 * @throws {InvalidStoredModelConfigurationError} When a card, parameter or default level is invalid.
 */
export function toStoredModel(
  provider: Pick<StoredProvider, "credential" | "imageProvider">,
  request: CreateModelProviderModelRequest & { endpointType: ModelEndpointType },
  currentModel?: StoredModel,
): StoredModel {
  const { credential, imageProvider } = provider;
  const providerType = request.endpointType;
  if (
    providerType !== "openai-images" &&
    (request.imageCapabilities !== undefined || request.imageProfileId !== undefined)
  ) {
    throw new InvalidStoredModelConfigurationError("仅图片模型可以配置图片能力。");
  }
  if (providerType !== "openai-images" && request.imageSizes !== undefined)
    throw new InvalidStoredModelConfigurationError("仅图片模型可以配置像素尺寸。");
  if (request.videoProfileId !== undefined && providerType !== "minimax-h3-videos")
    throw new InvalidStoredModelConfigurationError("仅 MiniMax H3 视频模型可关联内置规格。");
  if (request.videoOptions !== undefined && providerType !== "openai-videos")
    throw new InvalidStoredModelConfigurationError("仅 OpenAI Videos 支持自定义视频参数。");
  if ((providerType === "anthropic" || providerType === "google") && !credential.apiKey) {
    throw new InvalidStoredModelConfigurationError("此端点类型需要提供商配置 API Key。");
  }
  if (!isChatModelEndpoint(providerType)) {
    if (
      request.source !== "custom" ||
      request.contextLength ||
      request.capabilities?.length ||
      request.thinkingLevels?.length ||
      request.defaultThinkingLevel !== undefined ||
      request.thinkingMode ||
      Object.keys(request.parameters ?? {}).length
    ) {
      throw new InvalidStoredModelConfigurationError(
        `${providerType === "openai-images" ? "图片" : "视频"}生成模型不接受对话能力、思考或 Token 参数。`,
      );
    }
    if (providerType !== "openai-images") {
      const sameVideoModel =
        currentModel?.endpointType === providerType && currentModel.modelId === request.modelId;
      const videoProfileId =
        request.videoProfileId === undefined && sameVideoModel
          ? currentModel.videoProfileId
          : (request.videoProfileId ?? undefined);
      const videoOptions =
        request.videoOptions === undefined && sameVideoModel
          ? currentModel.videoOptions
          : (request.videoOptions ?? undefined);
      const preset = describeConfiguredVideoModel({
        endpointType: providerType,
        modelId: request.modelId,
        videoProfileId,
        videoOptions,
      });
      if (!preset)
        throw new InvalidStoredModelConfigurationError(
          "请为接口模型 ID 选择 MiniMax H3 内置规格。",
        );
      return {
        endpointType: providerType,
        source: "custom",
        modelId: request.modelId,
        label: preset.modelId === request.modelId ? preset.name : request.modelId,
        ...(videoOptions ? { videoOptions } : {}),
        ...(videoProfileId && videoProfileId !== request.modelId ? { videoProfileId } : {}),
        capabilities: [],
        thinkingLevels: [],
        parameters: {},
        enabled: request.enabled ?? currentModel?.enabled ?? true,
      };
    }
    if (imageProvider === "openai" && request.imageProfileId)
      throw new InvalidStoredModelConfigurationError("OpenAI 图片模型请直接提交模型 ID。");
    const sameImageModel =
      currentModel?.endpointType === "openai-images" && currentModel.modelId === request.modelId;
    // 省略规格时沿用同一模型的旧关联，供历史请求重试校验。
    const imageProfileId =
      request.imageProfileId === undefined && sameImageModel
        ? currentModel.imageProfileId
        : (request.imageProfileId ?? undefined);
    const imageSizes = request.imageSizes ?? (sameImageModel ? currentModel.imageSizes : undefined);
    const adapter = imageProvider ? getImageProviderAdapter(imageProvider) : undefined;
    const identity = { modelId: request.modelId, profileId: imageProfileId };
    let description: ImageModelDescription | undefined;
    try {
      description = adapter?.describeModel(identity);
      if (imageSizes?.length) {
        if (!adapter)
          throw new InvalidStoredModelConfigurationError("请在提供商设置中选择图片服务商。");
        for (const size of imageSizes) adapter.resolvePixelSize(identity, size);
      }
    } catch (error) {
      if (error instanceof InvalidImageModelProfileError || error instanceof ImageProviderError)
        throw new InvalidStoredModelConfigurationError(error.message);
      throw error;
    }
    const preset = description?.preset;
    if (imageProvider === "agnes" && description && !preset)
      throw new InvalidStoredModelConfigurationError("请为接口模型 ID 选择内置模型规格后保存。");
    const supportedCapabilities: readonly ImageOperation[] = description?.imageCapabilities ?? [
      "text-to-image",
    ];
    const previousCapabilities = sameImageModel ? currentModel.imageCapabilities : undefined;
    // OpenAI 表单沿用同一模型仍有效的能力，新增模型采用规格默认值。
    const inheritedCapabilities =
      imageProvider === "openai"
        ? previousCapabilities?.filter((operation) => supportedCapabilities.includes(operation))
        : previousCapabilities;
    const imageCapabilities =
      request.imageCapabilities ??
      (inheritedCapabilities?.length ? inheritedCapabilities : supportedCapabilities);
    if (
      description &&
      imageCapabilities.some((operation) => !supportedCapabilities.includes(operation))
    )
      throw new InvalidStoredModelConfigurationError("所选图片模型不支持声明的能力。");
    return {
      endpointType: providerType,
      source: "custom",
      modelId: request.modelId,
      label: preset?.modelId === request.modelId ? preset.name : request.modelId,
      capabilities: [],
      thinkingLevels: [],
      parameters: {},
      imageCapabilities: [...imageCapabilities],
      ...(imageProfileId ? { imageProfileId } : {}),
      ...(imageSizes?.length ? { imageSizes: [...imageSizes] } : {}),
      enabled: request.enabled ?? currentModel?.enabled ?? true,
    };
  }
  const sameTarget =
    currentModel?.endpointType === providerType &&
    (request.source === "catalog"
      ? currentModel.source === "catalog" && currentModel.cardId === request.cardId
      : currentModel.source === "custom" && currentModel.modelId === request.modelId);
  const parameters =
    request.parameters ?? (sameTarget && currentModel ? currentModel.parameters : {});

  try {
    const resolved =
      request.source === "catalog"
        ? resolveCatalogModelConfiguration(providerType, request.cardId, parameters)
        : resolveCustomModelConfiguration({
            type: providerType,
            modelId: request.modelId,
            ...(request.contextLength ? { contextLength: request.contextLength } : {}),
            capabilities:
              request.capabilities ?? (sameTarget && currentModel ? currentModel.capabilities : []),
            parameters,
          });
    const thinkingLevels =
      request.thinkingLevels ?? (sameTarget ? currentModel?.thinkingLevels : undefined);
    const thinkingMode =
      request.thinkingMode ?? (sameTarget ? currentModel?.thinkingMode : undefined);
    const thinking = getChatModelThinking({
      type: providerType,
      modelId: resolved.modelId,
      ...(credential.baseURL ? { baseURL: credential.baseURL } : {}),
      ...(thinkingLevels ? { thinkingLevels } : {}),
      ...(thinkingMode ? { thinkingMode } : {}),
    });
    const defaultThinkingLevel =
      request.defaultThinkingLevel === undefined && sameTarget
        ? currentModel?.defaultThinkingLevel
        : request.defaultThinkingLevel;
    const hasValidDefault =
      defaultThinkingLevel != null && thinking.thinkingLevels.includes(defaultThinkingLevel);
    if (request.defaultThinkingLevel != null && !hasValidDefault) {
      throw new InvalidStoredModelConfigurationError("默认思考等级必须是模型的可用思考等级。");
    }
    const values = {
      endpointType: providerType,
      ...copyResolvedConfiguration(resolved),
      thinkingLevels: [...thinking.thinkingLevels],
      ...(hasValidDefault ? { defaultThinkingLevel } : {}),
      ...(thinking.thinkingMode ? { thinkingMode: thinking.thinkingMode } : {}),
      enabled: request.enabled ?? currentModel?.enabled ?? true,
    };
    return request.source === "catalog"
      ? { source: "catalog", cardId: request.cardId, ...values }
      : { source: "custom", ...values };
  } catch (error) {
    if (error instanceof InvalidModelParametersError || error instanceof ModelCardNotFoundError) {
      throw new InvalidStoredModelConfigurationError(error.message, { cause: error });
    }
    throw error;
  }
}

/**
 * Checks uniqueness of an endpoint/model ID pair within one provider.
 *
 * @param models - Provider-owned UUID-keyed model collection.
 * @param modelId - External provider model identifier to search for.
 * @param endpointType - Request protocol; identical IDs may use different endpoints.
 * @param excludedId - Existing configuration UUID ignored during update.
 * @returns Whether another model already uses the identifier.
 */
export function hasModelId(
  models: StoredProvider["models"],
  modelId: string,
  endpointType: ModelEndpointType,
  excludedId?: string,
): boolean {
  return Object.entries(models).some(
    ([id, model]) =>
      id !== excludedId && model.modelId === modelId && model.endpointType === endpointType,
  );
}

function toPublicCredential(credential: StoredProvider["credential"]) {
  return {
    baseURL: credential.baseURL,
    hasApiKey: credential.apiKey !== undefined,
  };
}

function toCredentialDetail(
  credential: StoredProvider["credential"],
): ModelProviderCredentialDetail {
  return {
    baseURL: credential.baseURL,
    hasApiKey: credential.apiKey !== undefined,
    ...(credential.apiKey ? { apiKey: credential.apiKey } : {}),
  };
}

function copyResolvedConfiguration(
  resolved: ReturnType<typeof resolveCustomModelConfiguration>,
): Omit<
  StoredModel,
  | "source"
  | "cardId"
  | "enabled"
  | "thinkingLevels"
  | "defaultThinkingLevel"
  | "thinkingMode"
  | "endpointType"
> {
  return {
    modelId: resolved.modelId,
    label: resolved.label,
    ...(resolved.contextLength ? { contextLength: resolved.contextLength } : {}),
    ...(resolved.outputLength ? { outputLength: resolved.outputLength } : {}),
    capabilities: [...resolved.capabilities],
    parameters: { ...resolved.parameters },
  };
}
