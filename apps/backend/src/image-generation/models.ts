import type {
  ImageRequest,
  ImageModelCapability,
  ImageOperation,
  ImageExecutionSnapshot,
} from "@meerkat/protocol";
import type { ImageApi, ImageModel } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  IMAGES_API,
  createImageProviderApi,
  getImageProviderAdapter,
  type ImageProviderFailure,
  type ResolvedImageRequest,
} from "@meerkat/model-providers";
import type { ModelProviderService } from "../model/configure.js";
import { ApiServiceError } from "../server/errors.js";
import { describeConfiguredImageModel } from "../model/image-configuration.js";
import { createHash } from "node:crypto";

export const MAX_IMAGE_INPUT_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_OUTPUT_BYTES = 24 * 1024 * 1024;

/** 按服务商解析图片能力、协议和输出规格，以隔离的 Pi 注册冻结单次执行。 */
export class ImageGenerationModels {
  public constructor(
    private readonly runtime: ModelRuntime,
    private readonly providers: ModelProviderService,
  ) {}

  /** Compares the selected in-memory configuration without persisting credentials or raw settings. */
  public configurationKey(providerId: string, modelId: string): string {
    const provider = this.providers.getProvider(providerId);
    const model = provider?.models.find(
      (candidate) => candidate.modelId === modelId && candidate.type === "image",
    );
    return createHash("sha256")
      .update(
        JSON.stringify(
          provider
            ? {
                enabled: provider.enabled,
                type: provider.type,
                imageProvider: provider.imageProvider,
                credential: provider.credential,
                model,
              }
            : null,
        ),
      )
      .digest("hex");
  }

  /** 返回已启用模型的有效能力及规格；不包含凭证，不宣称已完成真实服务验证。 */
  public list(): ImageModelCapability[] {
    return this.providers
      .listProviders()
      .filter((provider) => provider.enabled && provider.type === "image")
      .flatMap((provider) =>
        provider.models
          .filter((model) => model.enabled && model.type === "image")
          .flatMap((model): ImageModelCapability[] => {
            const description = describeConfiguredImageModel(provider.imageProvider, model);
            if (!description?.imageCapabilities.length) return [];
            return [
              {
                providerId: provider.id,
                providerName: provider.name,
                modelId: model.modelId,
                name: model.label,
                imageCapabilities: [...description.imageCapabilities],
                aspectRatios: [...description.aspectRatios],
                resolutions: [...description.resolutions],
                qualities: [],
                maxCount: 4,
                maxInputBytes: Math.min(
                  MAX_IMAGE_INPUT_BYTES,
                  description.limits.maxInputBytes ?? Infinity,
                ),
                maxOutputBytes: MAX_IMAGE_OUTPUT_BYTES,
              },
            ];
          }),
      );
  }

  /**
   * 在任何网络请求前校验操作及规格，并冻结实际协议和请求参数。
   * @param request - 已接收的模型选择、创作意图和可选输出规格。
   * @param onFailure - 本次执行的脱敏失败观察器。
   * @returns 已注册 Pi 模型、仅后端可见的凭证和可持久化的非敏感执行快照。
   * @throws {ApiServiceError} 模型不可用、能力或规格不受支持时拒绝执行。
   */
  public resolve(
    request: Pick<
      ImageRequest,
      "providerId" | "modelId" | "quality" | "aspectRatio" | "resolution"
    > & { operation: ImageOperation },
    onFailure?: (failure: ImageProviderFailure) => void,
    scopeId?: string,
  ): {
    model: ImageModel<ImageApi>;
    apiKey: string;
    executionSnapshot: ImageExecutionSnapshot;
    configurationKey: string;
    dispose: () => void;
  } {
    const provider = this.providers.getProvider(request.providerId);
    if (!provider?.enabled || provider.type !== "image")
      throw new ApiServiceError("MODEL_NOT_FOUND", "请配置并启用提供商及其图片模型。");
    const configured = provider.models.find(
      (model) => model.enabled && model.type === "image" && model.modelId === request.modelId,
    );
    if (!configured) throw new ApiServiceError("MODEL_NOT_FOUND", "所选图片模型不存在或已被禁用。");
    const description = describeConfiguredImageModel(provider.imageProvider, configured);
    if (!description)
      throw new ApiServiceError("INVALID_REQUEST", "所选图片模型规格不可用，请检查模型配置。");
    if (request.quality)
      throw new ApiServiceError("INVALID_REQUEST", "图片接口当前使用模型默认质量。");
    let resolved: ResolvedImageRequest;
    try {
      resolved = getImageProviderAdapter(description.provider).resolveRequest({
        model: description,
        operation: request.operation,
        aspectRatio: request.aspectRatio,
        resolution: request.resolution,
      });
    } catch (error) {
      throw new ApiServiceError(
        "INVALID_REQUEST",
        error instanceof Error ? error.message : "图片输出规格无效。",
      );
    }
    const executionSnapshot: ImageExecutionSnapshot = {
      version: 1,
      provider: resolved.provider,
      protocol: resolved.protocol,
      ...(resolved.profileId ? { profileId: resolved.profileId } : {}),
      outputOptions: resolved.outputOptions,
    };
    const apiKey = provider.credential.apiKey ?? "meerkat-runtime";
    const runtimeProviderId = scopeId
      ? `${provider.id}:images:call:${scopeId}`
      : `${provider.id}:images:${configured.id}:${request.operation}`;
    this.runtime.registerProvider(runtimeProviderId, {
      name: provider.name,
      baseUrl: provider.credential.baseURL,
      apiKey,
      images: {
        [IMAGES_API]: createImageProviderApi({
          request: resolved,
          maxImageBytes: MAX_IMAGE_OUTPUT_BYTES,
          maxInputBytes: MAX_IMAGE_INPUT_BYTES,
          anonymous: !provider.credential.apiKey,
          ...(onFailure ? { onFailure } : {}),
        }),
      },
      models: [
        {
          type: "image",
          id: configured.modelId,
          name: configured.label,
          api: IMAGES_API,
          input: request.operation === "text-to-image" ? ["text"] : ["text", "image"],
          output: ["image"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      ],
    });
    const model = this.runtime.getModelOfType("image", runtimeProviderId, request.modelId);
    if (!model) throw new ApiServiceError("MODEL_NOT_FOUND", "无法注册所选图片模型。");
    let disposed = false;
    return {
      model,
      apiKey,
      executionSnapshot,
      configurationKey: this.configurationKey(request.providerId, request.modelId),
      dispose: () => {
        if (scopeId && !disposed) this.runtime.unregisterProvider(runtimeProviderId);
        disposed = true;
      },
    };
  }
}
