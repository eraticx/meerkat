import {
  mcpServerConfigurationSchema,
  modelConfigurationCapabilitySchema,
  modelParameterValuesSchema,
  modelThinkingLevelsSchema,
  modelThinkingModeSchema,
  piThinkingLevelSchema,
  isChatModelEndpoint,
  compactUuidSchema,
  configuredModelIdSchema,
  createModelProviderRequestSchema,
  mcpServerIdSchema,
  modelReferenceSchema,
  modelEndpointTypeSchema,
  imageCapabilitiesSchema,
  imagePixelSizesSchema,
  defaultVideoOptions,
  legacyVideoSizes,
  videoModelAspectRatioSchema,
  videoOptionsSchema,
  videoResolutionSchema,
  sessionCompactionSettingsSchema,
  DEFAULT_SESSION_COMPACTION_TRIGGER_PERCENT,
} from "@meerkat/protocol";
import { z } from "zod";
import {
  validateLastUsedModel,
  validateQuickModel,
  validateModelProviderCredentials,
  validateModelProviderType,
} from "./model-config-validation.js";
import {
  controlConfigShape,
  createDefaultControlConfig,
  validateControlConfig,
} from "./control-config.js";

/** 仅读取旧本地配置时兼容分辨率格式。可精确映射的尺寸沿用原选择，否则使用标准预设。 */
const legacyVideoOptionsSchema = z
  .object({
    format: z.literal("duration-resolution"),
    operations: videoOptionsSchema.shape.operations,
    durations: videoOptionsSchema.shape.durations,
    defaultDuration: videoOptionsSchema.shape.defaultDuration,
    resolutions: z.array(videoResolutionSchema).max(videoResolutionSchema.options.length),
    resolution: videoResolutionSchema,
    aspectRatios: z
      .array(videoModelAspectRatioSchema)
      .max(videoModelAspectRatioSchema.options.length),
    defaultAspectRatio: videoModelAspectRatioSchema,
  })
  .strict()
  .refine(
    (value) =>
      value.resolutions.includes(value.resolution) &&
      value.aspectRatios.includes(value.defaultAspectRatio) &&
      new Set(value.resolutions).size === value.resolutions.length &&
      new Set(value.aspectRatios).size === value.aspectRatios.length,
  )
  .transform((value) => {
    const { operations, durations, defaultDuration, resolutions, aspectRatios } = value;
    const defaultSize = legacyVideoSizes[value.resolution + "/" + value.defaultAspectRatio];
    const sizes = resolutions
      .flatMap((resolution) =>
        aspectRatios.map((ratio) => legacyVideoSizes[resolution + "/" + ratio]),
      )
      .filter((size) => size !== undefined);
    return {
      ...defaultVideoOptions(),
      operations,
      durations,
      defaultDuration,
      ...(defaultSize ? { sizes, defaultSize } : {}),
    };
  })
  .pipe(videoOptionsSchema);

const modelShape = {
  endpointType: modelEndpointTypeSchema,
  modelId: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(200),
  contextLength: z.number().int().min(1).optional(),
  outputLength: z.number().int().min(1).optional(),
  capabilities: z.array(modelConfigurationCapabilitySchema).max(2).default([]),
  thinkingLevels: modelThinkingLevelsSchema,
  defaultThinkingLevel: piThinkingLevelSchema.optional(),
  thinkingMode: modelThinkingModeSchema.optional(),
  parameters: modelParameterValuesSchema.default({}),
  imageCapabilities: imageCapabilitiesSchema.optional(),
  imageProfileId: z.string().trim().min(1).max(200).optional(),
  imageSizes: imagePixelSizesSchema.optional(),
  videoProfileId: z.string().trim().min(1).max(200).optional(),
  videoOptions: videoOptionsSchema.or(legacyVideoOptionsSchema).optional(),
  enabled: z.boolean().default(true),
};
const configuredModelSchema = z
  .discriminatedUnion("source", [
    z
      .object({
        source: z.literal("catalog"),
        cardId: z.string().trim().min(1).max(200),
        ...modelShape,
      })
      .strict(),
    z.object({ source: z.literal("custom"), ...modelShape }).strict(),
  ])
  .superRefine((model, context) => {
    if (
      model.defaultThinkingLevel !== undefined &&
      (!isChatModelEndpoint(model.endpointType) ||
        !model.thinkingLevels.includes(model.defaultThinkingLevel))
    ) {
      context.addIssue({
        code: "custom",
        path: ["defaultThinkingLevel"],
        message: "默认思考等级必须是聊天模型的可用思考等级。",
      });
    }
    if (model.endpointType === "openai-images" && !model.imageCapabilities) {
      context.addIssue({
        code: "custom",
        path: ["imageCapabilities"],
        message: "图片模型必须声明操作能力。",
      });
    }
    if (
      model.endpointType !== "openai-images" &&
      (model.imageCapabilities !== undefined || model.imageProfileId !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["imageCapabilities"],
        message: "仅图片模型可以配置图片能力。",
      });
    }
    if (model.endpointType !== "openai-images" && model.imageSizes !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["imageSizes"],
        message: "仅图片模型可以配置像素尺寸。",
      });
    }
  });
/** 按当前端点和模型规格校验单个提供商及其共享连接。 */
export const modelProviderConfigSchema = z
  .object({
    type: createModelProviderRequestSchema.shape.type,
    imageProvider: createModelProviderRequestSchema.shape.imageProvider,
    videoProvider: createModelProviderRequestSchema.shape.videoProvider,
    name: createModelProviderRequestSchema.shape.name,
    credential: createModelProviderRequestSchema.shape.credential,
    models: z.record(configuredModelIdSchema, configuredModelSchema),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine(validateModelProviderCredentials)
  .superRefine(validateModelProviderType);

/** v1 requires an explicit, immutable category matching every model under each provider. */
export const meerkatConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    ...controlConfigShape,
    models: z
      .object({
        lastUsed: modelReferenceSchema.nullable(),
        quick: modelReferenceSchema.nullable(),
        providers: z.record(compactUuidSchema, modelProviderConfigSchema),
      })
      .strict()
      .superRefine(validateLastUsedModel)
      .superRefine(validateQuickModel),
    mcpServers: z.record(mcpServerIdSchema, mcpServerConfigurationSchema),
    /** Non-secret ownership and write intent; a pending record must be cleaned but is not yet adopted. */
    mcpOAuth: z
      .record(
        mcpServerIdSchema,
        z.enum(["persistent", "temporary", "pending-persistent", "temporary-pending-persistent"]),
      )
      .optional(),
    sessionCompaction: sessionCompactionSettingsSchema.default({
      triggerPercent: DEFAULT_SESSION_COMPACTION_TRIGGER_PERCENT,
    }),
    /** 本地观测配置重启生效，不控制产品模型计量，也不启用远程传输。 */
    telemetry: z
      .object({
        enabled: z.boolean().default(true),
        maxHistoryDays: z.number().int().min(1).max(365).default(7),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine(validateControlConfig);

export type MeerkatConfig = z.infer<typeof meerkatConfigSchema>;

/**
 * Creates a default v1 configuration with independent mutable collections.
 * @returns Empty provider/model settings alongside the default control configuration.
 */
export function createDefaultMeerkatConfig(): MeerkatConfig {
  return {
    schemaVersion: 1,
    ...createDefaultControlConfig(),
    models: { lastUsed: null, quick: null, providers: {} },
    mcpServers: {},
    sessionCompaction: {
      triggerPercent: DEFAULT_SESSION_COMPACTION_TRIGGER_PERCENT,
    },
    telemetry: { enabled: true, maxHistoryDays: 7 },
  };
}
