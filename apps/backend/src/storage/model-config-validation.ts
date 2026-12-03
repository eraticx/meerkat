import type { z } from "zod";
import {
  getModelProviderType,
  getVideoModelEndpoint,
  type ImageProvider,
  type ModelEndpointType,
  type ModelProviderType,
  type VideoProvider,
} from "@meerkat/protocol";
import {
  describeConfiguredVideoModel,
  hasValidVideoConnection,
} from "../model/video-configuration.js";

/** Validates the selected provider/model pair without coupling schemas to storage. */
export function validateLastUsedModel(
  models: {
    lastUsed: { providerId: string; modelId: string } | null;
    providers: Record<string, { type: ModelProviderType; models: Record<string, unknown> }>;
  },
  context: z.RefinementCtx,
): void {
  if (!models.lastUsed) return;
  const provider = models.providers[models.lastUsed.providerId];
  if (!provider) {
    context.addIssue({
      code: "custom",
      path: ["lastUsed", "providerId"],
      message: "Last used model provider does not exist",
    });
  } else if (!provider.models[models.lastUsed.modelId]) {
    context.addIssue({
      code: "custom",
      path: ["lastUsed", "modelId"],
      message: "Last used model does not exist under its provider",
    });
  } else if (provider.type !== "chat") {
    context.addIssue({
      code: "custom",
      path: ["lastUsed"],
      message: "Last used model must be a chat model",
    });
  }
}

/** Validates quick-model references, retaining disabled chat models for later re-enabling. */
export function validateQuickModel(
  models: {
    quick: { providerId: string; modelId: string } | null;
    providers: Record<string, { type: ModelProviderType; models: Record<string, unknown> }>;
  },
  context: z.RefinementCtx,
): void {
  if (!models.quick) return;
  const provider = models.providers[models.quick.providerId];
  if (!provider) {
    context.addIssue({
      code: "custom",
      path: ["quick", "providerId"],
      message: "Quick model provider does not exist",
    });
  } else if (!provider.models[models.quick.modelId]) {
    context.addIssue({
      code: "custom",
      path: ["quick", "modelId"],
      message: "Quick model does not exist under its provider",
    });
  } else if (provider.type !== "chat") {
    context.addIssue({
      code: "custom",
      path: ["quick"],
      message: "Quick model must be a chat model",
    });
  }
}

/** Keeps manually edited shared credentials valid for every configured native endpoint. */
export function validateModelProviderCredentials(
  provider: {
    credential: { baseURL: string; apiKey?: string | undefined };
    videoProvider?: VideoProvider | undefined;
    models: Record<string, { endpointType: string }>;
  },
  context: z.RefinementCtx,
): void {
  if (
    provider.videoProvider &&
    !hasValidVideoConnection(provider.videoProvider, provider.credential)
  )
    context.addIssue({
      code: "custom",
      path: ["credential"],
      message: "视频服务商需要有效的 HTTPS API 地址和 API Key。",
    });
  if (
    !provider.credential.apiKey &&
    Object.values(provider.models).some(
      (model) => model.endpointType === "anthropic" || model.endpointType === "google",
    )
  ) {
    context.addIssue({
      code: "custom",
      path: ["credential", "apiKey"],
      message: "Native model endpoints require an API key",
    });
  }
}

/** 校验媒体服务商所属分类，并保证已保存的模型端点与供应商一致。 */
export function validateModelProviderType(
  provider: {
    type: ModelProviderType;
    imageProvider?: ImageProvider | undefined;
    videoProvider?: VideoProvider | undefined;
    models: Record<
      string,
      { endpointType: ModelEndpointType; modelId: string; videoProfileId?: string | undefined }
    >;
  },
  context: z.RefinementCtx,
): void {
  if (
    provider.type === "image"
      ? provider.imageProvider === undefined
      : provider.imageProvider !== undefined
  ) {
    context.addIssue({
      code: "custom",
      path: ["imageProvider"],
      message: "图片类型必须配置图片服务商，其他类型不得配置。",
    });
  }
  if (provider.type !== "video" && provider.videoProvider !== undefined) {
    context.addIssue({
      code: "custom",
      path: ["videoProvider"],
      message: "仅视频类型提供商可以配置视频服务商。",
    });
  }
  for (const [id, model] of Object.entries(provider.models)) {
    if (
      getModelProviderType(model.endpointType) !== provider.type ||
      (provider.type === "video" &&
        model.endpointType !== getVideoModelEndpoint(provider.videoProvider))
    ) {
      context.addIssue({
        code: "custom",
        path: ["models", id, "endpointType"],
        message: "模型端点与提供商的模型类型不匹配。",
      });
    } else if (
      model.videoProfileId &&
      !describeConfiguredVideoModel(provider.videoProvider, model)
    ) {
      context.addIssue({
        code: "custom",
        path: ["models", id, "videoProfileId"],
        message: "视频模型规格与服务商不匹配。",
      });
    }
  }
}
