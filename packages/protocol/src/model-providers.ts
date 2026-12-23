import { z } from "zod";

import {
  chatModelCardSchema,
  modelCapabilitySchema,
  modelConfigurationCapabilitySchema,
  modelParameterSchema,
  modelParameterValuesSchema,
  modelThinkingLevelsSchema,
  modelThinkingModeSchema,
} from "./model-cards.js";
import { effectiveImageCapabilitiesSchema, imageCapabilitiesSchema } from "./image-capabilities.js";
import {
  imageAspectRatioSchema,
  imagePixelSizesSchema,
  imageQualitySchema,
  imageResolutionSchema,
} from "./image-output.js";
import { piThinkingLevelSchema } from "./pi-wire-common.js";
import { compactUuidSchema, shortHexIdSchema } from "./uuid.js";
import {
  videoModelPresetSchema,
  videoProviderSchema,
  videoOptionsSchema,
  type VideoProvider,
} from "./video-models.js";

/** 配置模型的 16 位小写十六进制 ID。 */
export const configuredModelIdSchema = shortHexIdSchema;

const httpUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2_048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }, "Must be an HTTP(S) URL");

const apiKeySchema = z.string().min(1).max(10_000);

/** Request protocol selected independently for each configured model. */
export const modelEndpointTypeSchema = z.enum([
  "openai-compatible",
  "openai-response",
  "openai-images",
  "openai-videos",
  "minimax-h3-videos",
  "anthropic",
  "google",
]);

export type ModelEndpointType = z.infer<typeof modelEndpointTypeSchema>;

/** Provider category fixed at creation; all owned models must use a matching endpoint. */
export const modelProviderTypeSchema = z.enum(["chat", "image", "video"]);
export type ModelProviderType = z.infer<typeof modelProviderTypeSchema>;

/** 图片服务商标识；同一 provider 下的图片模型共享该选择。 */
export const imageProviderSchema = z.enum(["agnes", "openai"]);
export type ImageProvider = z.infer<typeof imageProviderSchema>;

/** Category-specific endpoints; the first endpoint is the default for newly added models. */
export const modelProviderEndpointTypes: Record<
  ModelProviderType,
  readonly [ModelEndpointType, ...ModelEndpointType[]]
> = {
  chat: ["openai-compatible", "openai-response", "anthropic", "google"],
  image: ["openai-images"],
  video: ["openai-videos", "minimax-h3-videos"],
};

/**
 * Resolves the category of a supported request protocol without inspecting model names.
 * @param endpointType - Validated model request protocol.
 * @returns The provider category required by that protocol.
 * @throws {Error} If an unsupported protocol is passed without schema validation.
 */
export function getModelProviderType(endpointType: ModelEndpointType): ModelProviderType {
  const type = modelProviderTypeSchema.options.find((category) =>
    modelProviderEndpointTypes[category].includes(endpointType),
  );
  if (!type) throw new Error("Unsupported model endpoint type");
  return type;
}

export type VideoModelEndpoint = "openai-videos" | "minimax-h3-videos";

/** 将旧配置的提供商标记转换为省略端点时的兼容默认值。 */
export function getVideoModelEndpoint(provider: VideoProvider): VideoModelEndpoint {
  switch (provider) {
    case "openai":
      return "openai-videos";
    case "minimax-h3":
      return "minimax-h3-videos";
  }
}

/** 缩窄到可创建和续查视频任务的端点。 */
export function isVideoModelEndpoint(endpoint: ModelEndpointType): endpoint is VideoModelEndpoint {
  return getModelProviderType(endpoint) === "video";
}

/** 区分可注册为文本客户端的协议。 */
export function isChatModelEndpoint(
  endpointType: ModelEndpointType,
): endpointType is Exclude<ModelEndpointType, "openai-images" | VideoModelEndpoint> {
  return getModelProviderType(endpointType) === "chat";
}

/** Non-sensitive connection shared by all models under a provider. */
export const modelProviderCredentialSchema = z
  .object({ baseURL: httpUrlSchema, hasApiKey: z.boolean() })
  .strict();

export type ModelProviderCredential = z.infer<typeof modelProviderCredentialSchema>;

/** Sensitive connection details loaded only while editing one provider. */
export const modelProviderCredentialDetailSchema = modelProviderCredentialSchema.extend({
  apiKey: apiKeySchema.optional(),
});

export type ModelProviderCredentialDetail = z.infer<typeof modelProviderCredentialDetailSchema>;

/** Origin of one configured model and its editable constraints. */
export const modelConfigurationSourceSchema = z.enum(["catalog", "custom"]);

export type ModelConfigurationSource = z.infer<typeof modelConfigurationSourceSchema>;

/** Configured model operation and request protocol, independent of its shared connection. */
export const modelProviderModelSchema = z
  .object({
    id: configuredModelIdSchema,
    endpointType: modelEndpointTypeSchema,
    type: modelProviderTypeSchema,
    source: modelConfigurationSourceSchema,
    cardId: z.string().trim().min(1).max(200).optional(),
    modelId: z.string().trim().min(1).max(200),
    label: z.string().trim().min(1).max(200),
    contextLength: z.number().int().min(1).optional(),
    outputLength: z.number().int().min(1).optional(),
    capabilities: z.array(modelCapabilitySchema).max(3),
    thinkingLevels: modelThinkingLevelsSchema,
    /** 聊天模型可选的默认等级；未设置时省略。 */
    defaultThinkingLevel: piThinkingLevelSchema.optional(),
    thinkingMode: modelThinkingModeSchema.optional(),
    parameters: modelParameterValuesSchema,
    /** 当前配置允许的图片操作。旧配置失去全部有效能力时返回空数组。 */
    imageCapabilities: effectiveImageCapabilitiesSchema.optional(),
    /** Agnes 代理或旧配置关联的内置规格，发送请求时使用 modelId。 */
    imageProfileId: z.string().trim().min(1).max(200).optional(),
    /** 手动覆盖的输出宽高，按设置顺序返回。 */
    imageSizes: imagePixelSizesSchema.optional(),
    /** 中转视频模型关联的内置规格，实际请求使用 modelId。 */
    videoProfileId: z.string().trim().min(1).max(200).optional(),
    /** 仅 /videos 返回该模型的有效参数格式和能力。 */
    videoOptions: videoOptionsSchema.optional(),
    enabled: z.boolean(),
  })
  .strict()
  .superRefine((model, context) => {
    if (model.videoProfileId && model.endpointType !== "minimax-h3-videos") {
      context.addIssue({
        code: "custom",
        path: ["videoProfileId"],
        message: "仅 MiniMax H3 视频模型可关联内置规格。",
      });
    }
    if (model.videoOptions && model.endpointType !== "openai-videos") {
      context.addIssue({
        code: "custom",
        path: ["videoOptions"],
        message: "仅 OpenAI Videos 支持自定义视频参数。",
      });
    }
    if (model.type === "image" && !model.imageCapabilities) {
      context.addIssue({
        code: "custom",
        path: ["imageCapabilities"],
        message: "图片模型必须返回有效操作能力列表。",
      });
    }
    if (model.source === "catalog" && !model.cardId) {
      context.addIssue({
        code: "custom",
        path: ["cardId"],
        message: "Catalog model requires cardId",
      });
    }
    if (model.source === "custom" && model.cardId) {
      context.addIssue({
        code: "custom",
        path: ["cardId"],
        message: "Custom model cannot use cardId",
      });
    }
  });

export type ModelProviderModel = z.infer<typeof modelProviderModelSchema>;

/** Non-sensitive model provider values returned to Desktop. */
export const modelProviderSchema = z
  .object({
    id: compactUuidSchema,
    type: modelProviderTypeSchema,
    /** 图片类型必须显式配置服务商，其他类型不得配置。 */
    imageProvider: imageProviderSchema.optional(),
    /** 仅兼容旧视频提供商，模型可独立选择端点。 */
    videoProvider: videoProviderSchema.optional(),
    name: z.string().trim().min(1).max(100),
    credential: modelProviderCredentialSchema,
    models: z.array(modelProviderModelSchema),
    enabled: z.boolean(),
  })
  .strict()
  .refine(
    (provider) =>
      provider.type === "image"
        ? provider.imageProvider !== undefined
        : provider.imageProvider === undefined,
    {
      path: ["imageProvider"],
      message: "图片类型必须配置图片服务商，其他类型不得配置。",
    },
  )
  .refine((provider) => provider.type === "video" || provider.videoProvider === undefined, {
    path: ["videoProvider"],
    message: "仅视频类型可保留旧视频服务商。",
  });

export type ModelProvider = z.infer<typeof modelProviderSchema>;

/** Provider values including the stored credential secret for an explicit edit request. */
export const modelProviderDetailSchema = modelProviderSchema.safeExtend({
  credential: modelProviderCredentialDetailSchema,
});

export type ModelProviderDetail = z.infer<typeof modelProviderDetailSchema>;

const createCredentialSchema = z
  .object({ baseURL: httpUrlSchema, apiKey: apiKeySchema.optional() })
  .strict();

const updateCredentialSchema = createCredentialSchema.extend({
  apiKey: apiKeySchema.nullable().optional(),
});

/** 新建时固定模型分类，视频协议由模型选择。 */
export const createModelProviderRequestSchema = z
  .object({
    type: modelProviderTypeSchema,
    imageProvider: imageProviderSchema.optional(),
    videoProvider: videoProviderSchema.optional(),
    name: z.string().trim().min(1).max(100),
    credential: createCredentialSchema,
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (provider) =>
      provider.type === "image"
        ? provider.imageProvider !== undefined
        : provider.imageProvider === undefined,
    {
      path: ["imageProvider"],
      message: "图片类型提供商必须选择服务商，其他类型不得配置图片服务商。",
    },
  )
  .refine((provider) => provider.type === "video" || provider.videoProvider === undefined, {
    path: ["videoProvider"],
    message: "仅视频类型可指定旧视频服务商。",
  });

export type CreateModelProviderRequest = z.infer<typeof createModelProviderRequestSchema>;

/** 更新 provider 的可编辑配置。省略服务商时保留原值。 */
export const updateModelProviderRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    imageProvider: imageProviderSchema.optional(),
    videoProvider: videoProviderSchema.optional(),
    credential: updateCredentialSchema,
    enabled: z.boolean().optional(),
  })
  .strict();

export type UpdateModelProviderRequest = z.infer<typeof updateModelProviderRequestSchema>;

/** Stable configured provider/model reference shared by model settings and selections. */
export const modelReferenceSchema = z
  .object({ providerId: compactUuidSchema, modelId: configuredModelIdSchema })
  .strict();

export type ModelReference = z.infer<typeof modelReferenceSchema>;

/** Most recently selected provider/model pair restored by Desktop. */
export const lastUsedModelSchema = modelReferenceSchema;

export type LastUsedModel = z.infer<typeof lastUsedModelSchema>;

/** Quick-task model setting; null delegates to each task's automatic selection rules. */
export const quickModelSettingsSchema = z
  .object({ quick: modelReferenceSchema.nullable() })
  .strict();
export type QuickModelSettings = z.infer<typeof quickModelSettingsSchema>;

/** Read/update response with no provider credentials. */
export const quickModelResponseSchema = quickModelSettingsSchema;
export type QuickModelResponse = z.infer<typeof quickModelResponseSchema>;

/** Replaces the quick-task model reference without invoking a model. */
export const updateQuickModelRequestSchema = quickModelSettingsSchema;
export type UpdateQuickModelRequest = z.infer<typeof updateQuickModelRequestSchema>;

export const listModelProvidersResponseSchema = z
  .object({
    providers: z.array(modelProviderSchema),
    lastUsedModel: lastUsedModelSchema.nullable(),
  })
  .strict();

export type ListModelProvidersResponse = z.infer<typeof listModelProvidersResponseSchema>;

/** 管理页用于识别和删除无法加载的配置，删除 ID 由本次 Backend 启动分配。 */
export const unavailableModelProviderSchema = z
  .object({ id: compactUuidSchema, name: modelProviderSchema.shape.name.nullable() })
  .strict();
export type UnavailableModelProvider = z.infer<typeof unavailableModelProviderSchema>;

/** 返回无法加载的提供商摘要。 */
export const listUnavailableModelProvidersResponseSchema = z
  .object({ providers: z.array(unavailableModelProviderSchema) })
  .strict();

export const getModelProviderResponseSchema = z
  .object({ provider: modelProviderDetailSchema })
  .strict();

export type GetModelProviderResponse = z.infer<typeof getModelProviderResponseSchema>;

export const createModelProviderResponseSchema = z
  .object({ provider: modelProviderSchema })
  .strict();

export type CreateModelProviderResponse = z.infer<typeof createModelProviderResponseSchema>;

export const updateModelProviderResponseSchema = createModelProviderResponseSchema;

export type UpdateModelProviderResponse = z.infer<typeof updateModelProviderResponseSchema>;

const modelMutationBaseShape = {
  /** 视频模型可沿用原端点或兼容默认值，其他模型须显式指定。 */
  endpointType: modelEndpointTypeSchema.optional(),
  thinkingLevels: modelThinkingLevelsSchema.optional(),
  /** 默认等级必须可用；省略保留同一模型仍有效的设置，null 清除。 */
  defaultThinkingLevel: piThinkingLevelSchema.nullable().optional(),
  thinkingMode: modelThinkingModeSchema.optional(),
  parameters: modelParameterValuesSchema.optional(),
  /** 图片操作能力，省略时沿用同一模型的声明或采用适配器默认值。 */
  imageCapabilities: imageCapabilitiesSchema.optional(),
  /** Agnes 可关联内置规格。null 清除原有关联。 */
  imageProfileId: z.string().trim().min(1).max(200).nullable().optional(),
  /** 可选输出宽高。省略保留同一模型的覆盖列表，空数组恢复模型默认。 */
  imageSizes: imagePixelSizesSchema.optional(),
  /** 中转视频模型采用的内置规格。null 清除关联。 */
  videoProfileId: z.string().trim().min(1).max(200).nullable().optional(),
  /** 仅 openai-videos 使用。省略沿用同一模型的设置，null 恢复标准默认值。 */
  videoOptions: videoOptionsSchema.nullable().optional(),
  enabled: z.boolean().optional(),
};

/** Request body for adding one catalog-backed or custom model. */
export const createModelProviderModelRequestSchema = z.discriminatedUnion("source", [
  z
    .object({
      source: z.literal("catalog"),
      cardId: z.string().trim().min(1).max(200),
      ...modelMutationBaseShape,
    })
    .strict(),
  z
    .object({
      source: z.literal("custom"),
      modelId: z.string().trim().min(1).max(200),
      contextLength: z.number().int().min(1).optional(),
      capabilities: z.array(modelConfigurationCapabilitySchema).max(2).optional(),
      ...modelMutationBaseShape,
    })
    .strict(),
]);

export type CreateModelProviderModelRequest = z.infer<typeof createModelProviderModelRequestSchema>;

/** Request body for replacing one catalog-backed or custom model configuration. */
export const updateModelProviderModelRequestSchema = createModelProviderModelRequestSchema;

export type UpdateModelProviderModelRequest = z.infer<typeof updateModelProviderModelRequestSchema>;

export const listModelProviderModelsResponseSchema = z
  .object({ models: z.array(modelProviderModelSchema) })
  .strict();

export type ListModelProviderModelsResponse = z.infer<typeof listModelProviderModelsResponseSchema>;

/** One external model ID returned by a provider's standard model-list endpoint. */
export const modelProviderAvailableModelSchema = z
  .object({ id: z.string().trim().min(1).max(200) })
  .strict();

export type ModelProviderAvailableModel = z.infer<typeof modelProviderAvailableModelSchema>;

/** Response containing models discovered from one configured provider credential. */
export const listModelProviderAvailableModelsResponseSchema = z
  .object({ models: z.array(modelProviderAvailableModelSchema).max(5_000) })
  .strict();

export type ListModelProviderAvailableModelsResponse = z.infer<
  typeof listModelProviderAvailableModelsResponseSchema
>;

export const modelProviderModelResponseSchema = z
  .object({ model: modelProviderModelSchema })
  .strict();

export type ModelProviderModelResponse = z.infer<typeof modelProviderModelResponseSchema>;

/** Pi prefill for an unsaved model; independent of configured overrides and credential secrets. */
export const modelThinkingMetadataResponseSchema = z
  .object({
    thinkingLevels: modelThinkingLevelsSchema,
    thinkingMode: modelThinkingModeSchema.optional(),
  })
  .strict();
export type ModelThinkingMetadata = z.infer<typeof modelThinkingMetadataResponseSchema>;

/** 适配器公布的图片能力和输出选项，用于只读模型规格卡。 */
export const imageModelSpecificationSchema = z
  .object({
    imageCapabilities: imageCapabilitiesSchema,
    aspectRatios: z.array(imageAspectRatioSchema),
    resolutions: z.array(imageResolutionSchema),
    qualities: z.array(imageQualitySchema).optional(),
    /** 添加模型时可继承的画布尺寸。 */
    defaultCanvasSizes: imagePixelSizesSchema.optional(),
  })
  .strict();
export type ImageModelSpecification = z.infer<typeof imageModelSpecificationSchema>;

/** 图片模型选择目录，由后端按提供商服务商过滤；与聊天模型卡保持独立。 */
export const imageModelPresetSchema = imageModelSpecificationSchema.extend({
  modelId: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
});
export type ImageModelPreset = z.infer<typeof imageModelPresetSchema>;

/** 按模型分类返回目录，媒体模型的规格由对应供应商提供。 */
export const listModelProviderModelCardsResponseSchema = z.discriminatedUnion("modelType", [
  z
    .object({
      modelType: z.literal("chat"),
      cards: z.array(chatModelCardSchema),
      customParameterSchema: modelParameterSchema,
    })
    .strict(),
  z
    .object({
      modelType: z.literal("image"),
      imageModels: z.array(imageModelPresetSchema),
      /** 只用于展示通用兼容规格，具体能力仍依赖实际服务商。 */
      fallbackSpecification: imageModelSpecificationSchema.optional(),
    })
    .strict(),
  z
    .object({ modelType: z.literal("video"), videoModels: z.array(videoModelPresetSchema) })
    .strict(),
]);

export type ListModelProviderModelCardsResponse = z.infer<
  typeof listModelProviderModelCardsResponseSchema
>;
