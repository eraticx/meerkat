import {
  getSupportedThinkingLevels,
  hasApi,
  normalizeContext,
  type Api,
  type FetchFunction,
  type Model,
  type SimpleStreamOptions,
  type StreamFunction,
} from "@earendil-works/pi-ai";

import { anthropicChatModelCards, createAnthropicChatModel } from "./anthropic.js";
import { createGoogleModel } from "./google.js";
import { createOpenAICompatibleModel } from "./openai-compatible.js";
import { createOpenAIResponseModel } from "./openai-response.js";
import { configureModelThinking } from "./configured-thinking.js";
import { createModelFetch } from "./fetch.js";
import { streamWithConnectionDiagnostics } from "./connection-errors.js";
import {
  anthropicParameterSchema,
  openAICompatibleParameterSchema,
  openAIResponseParameterSchema,
  resolveParameterValues,
} from "./parameter-schema.js";
import {
  InvalidModelParametersError,
  ModelCardNotFoundError,
  type ChatModelProviderType,
  type ConfiguredProviderChatModel,
  type CreateProviderChatModelOptions,
  type ModelParameterSchema,
  type ModelParameterValue,
  type ProviderChatModelCard,
  type ResolvedChatModelConfiguration,
} from "./types.js";

export * from "./types.js";
export { getErrorReason } from "./error-reason.js";
export {
  IMAGE_GENERATION_TIMEOUT_MS,
  IMAGES_API,
  createImageProviderApi,
  prepareImageProviderRequest,
} from "./images.js";
export { getImageProviderAdapter } from "./image-request.js";
export { InvalidImageModelProfileError } from "./image-model-presets.js";
export { ImageProviderError } from "./image-provider-types.js";
export type {
  ImageModelDescription,
  ImageModelPreset,
  ImageOutputOptions,
  ImageProviderAdapter,
  ImageProviderFailure,
  ImageProviderKind,
  ImageRequestProtocol,
  ResolvedImageRequest,
} from "./image-provider-types.js";
export { listProviderModels, ProviderModelDiscoveryError } from "./model-discovery.js";
export { createOpenAIVideosClient, type ProviderVideoJob } from "./openai-videos.js";
export { getVideoProviderAdapter } from "./video-request.js";
export { VideoProviderError } from "./video-transport.js";
export type {
  VideoGenerationInput,
  VideoModelDescription,
  VideoProviderAdapter,
  VideoProviderClient,
  VideoTaskHandle,
  VideoTaskObservation,
} from "./video-provider-types.js";

/**
 * Returns chat model cards for a request protocol in their declared display order.
 *
 * @param type - Request protocol selected on the configured model.
 * @returns Static card metadata; OpenAI API endpoints currently return an empty list.
 */
export function listChatModelCards(type: ChatModelProviderType): readonly ProviderChatModelCard[] {
  return type === "anthropic" ? anthropicChatModelCards : [];
}

/**
 * Returns the parameter schema used when a credential configures a custom model ID.
 *
 * @param type - Request protocol selected on the configured model.
 * @returns The trusted JSON Schema subset accepted by that adapter.
 */
export function getCustomModelParameterSchema(type: ChatModelProviderType): ModelParameterSchema {
  if (type === "anthropic") return anthropicParameterSchema;
  if (type === "openai-response") return openAIResponseParameterSchema;
  return openAICompatibleParameterSchema;
}

/**
 * Resolves a catalog card into durable model configuration values.
 *
 * @param type - Adapter kind that owns the card.
 * @param cardId - Provider-scoped stable card identifier.
 * @param parameters - Untrusted scalar values to validate against the final card schema.
 * @returns A normalized snapshot suitable for v1 configuration storage.
 * @throws {ModelCardNotFoundError} When the card is not present for the provider.
 * @throws {InvalidModelParametersError} When a value violates the card schema.
 */
export function resolveCatalogModelConfiguration(
  type: ChatModelProviderType,
  cardId: string,
  parameters: Readonly<Record<string, ModelParameterValue>> = {},
): ResolvedChatModelConfiguration {
  const card = listChatModelCards(type).find(({ id }) => id === cardId);
  if (!card) {
    throw new ModelCardNotFoundError(cardId);
  }
  return {
    modelId: card.name,
    label: card.label,
    contextLength: card.contextSize,
    outputLength: card.outputSize,
    capabilities: card.capabilities.filter((capability) => capability !== "reasoning"),
    parameters: resolveParameterValues(card.parameterSchema, parameters),
  };
}

/**
 * Validates a custom model while preserving user-declared capabilities and limits.
 *
 * @param options - Provider kind, external model ID, optional limits, capabilities and values.
 * @returns A normalized snapshot suitable for v1 configuration storage.
 * @throws {InvalidModelParametersError} When a value violates the adapter schema.
 */
export function resolveCustomModelConfiguration(options: {
  readonly type: ChatModelProviderType;
  readonly modelId: string;
  readonly contextLength?: number;
  readonly capabilities?: readonly ("vision" | "tools")[];
  readonly parameters?: Readonly<Record<string, ModelParameterValue>>;
}): ResolvedChatModelConfiguration {
  return {
    modelId: options.modelId,
    label: options.modelId,
    ...(options.contextLength ? { contextLength: options.contextLength } : {}),
    capabilities: options.capabilities ?? [],
    parameters: resolveParameterValues(
      getCustomModelParameterSchema(options.type),
      options.parameters,
    ),
  };
}

/**
 * Projects Pi prefill or saved overrides without credentials or network access.
 * @param options - Request protocol, model ID, endpoint and optional saved thinking controls.
 * @returns Reasoning support, effective levels and the Anthropic wire mode when available.
 */
export function getChatModelThinking(options: {
  readonly type: ChatModelProviderType;
  readonly modelId: string;
  readonly baseURL?: string;
  readonly thinkingLevels?: CreateProviderChatModelOptions["thinkingLevels"];
  readonly thinkingMode?: CreateProviderChatModelOptions["thinkingMode"];
}) {
  const prefilled =
    options.type === "anthropic"
      ? createAnthropicChatModel(options).model
      : options.type === "google"
        ? createGoogleModel(options).model
        : options.type === "openai-response"
          ? createOpenAIResponseModel({ ...options, baseURL: options.baseURL ?? "" }).model
          : createOpenAICompatibleModel({ ...options, baseURL: options.baseURL ?? "" }).model;
  const model = configureModelThinking(prefilled, options.thinkingLevels, options.thinkingMode);
  return {
    reasoning: model.reasoning,
    thinkingLevels:
      options.thinkingLevels !== undefined
        ? options.thinkingLevels.length
          ? getSupportedThinkingLevels(model)
          : []
        : model.reasoning
          ? getSupportedThinkingLevels(model)
          : [],
    ...(hasApi(model, "anthropic-messages") && (options.thinkingMode || prefilled.reasoning)
      ? {
          thinkingMode: model.compat?.forceAdaptiveThinking
            ? ("adaptive" as const)
            : ("budget" as const),
        }
      : {}),
  };
}

/**
 * Creates a provider-backed model and provider-neutral call settings from stored values.
 *
 * @param options - Credential connection, external model ID, optional card and parameter values.
 * @returns A Runtime ModelClient that hides the provider SDK and request-scoped settings.
 * @throws {ModelCardNotFoundError} When a catalog-backed model references a missing card.
 * @throws {InvalidModelParametersError} When credentials or parameter values are invalid.
 */
export function createProviderChatModel(
  options: CreateProviderChatModelOptions,
): ConfiguredProviderChatModel {
  const schema = options.cardId
    ? findRequiredCard(options.type, options.cardId).parameterSchema
    : getCustomModelParameterSchema(options.type);
  const parameters = resolveParameterValues(schema, options.parameters);
  const maxOutputTokens = numericParameter(parameters["maxOutputTokens"]);
  const modelMetadata = {
    ...(options.contextLength ? { contextLength: options.contextLength } : {}),
    ...(options.outputLength ? { maxOutputTokens: options.outputLength } : {}),
  };

  if (options.type === "anthropic") {
    if (!options.apiKey) {
      throw new InvalidModelParametersError("Anthropic credential requires an API key");
    }
    const adapter = createAnthropicChatModel({
      modelId: options.modelId,
      ...(options.baseURL ? { baseURL: options.baseURL } : {}),
      ...modelMetadata,
    });
    return toConfiguredProviderChatModel(
      adapter.model,
      adapter.stream,
      options.apiKey,
      createModelFetch(),
      maxOutputTokens,
      options,
    );
  }
  if (options.type === "google") {
    if (!options.apiKey) {
      throw new InvalidModelParametersError("Google credential requires an API key");
    }
    // Gemini 2.5+ implicit caching is provider-managed. Explicit cachedContent requires a
    // separate create/refresh/delete lifecycle and is intentionally not attached to chat calls.
    const adapter = createGoogleModel({
      modelId: options.modelId,
      ...(options.baseURL ? { baseURL: options.baseURL } : {}),
      ...modelMetadata,
    });
    return toConfiguredProviderChatModel(
      adapter.model,
      adapter.stream,
      options.apiKey,
      undefined,
      maxOutputTokens,
      options,
    );
  }
  if (options.type === "openai-response") {
    if (!options.baseURL) {
      throw new InvalidModelParametersError("OpenAI Responses credential requires a base URL");
    }
    const adapter = createOpenAIResponseModel({
      baseURL: options.baseURL,
      modelId: options.modelId,
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      ...modelMetadata,
      vision: options.capabilities?.includes("vision") ?? false,
      reasoningSummary: parameters["reasoningSummary"] === "auto" ? "auto" : "off",
    });
    return toConfiguredProviderChatModel(
      adapter.model,
      adapter.stream,
      options.apiKey ?? "unused",
      createModelFetch({ stripAuthorization: !options.apiKey }),
      maxOutputTokens,
      options,
    );
  }
  if (!options.baseURL) {
    throw new InvalidModelParametersError("OpenAI-compatible credential requires a base URL");
  }
  const adapter = createOpenAICompatibleModel({
    baseURL: options.baseURL,
    modelId: options.modelId,
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    ...modelMetadata,
    vision: options.capabilities?.includes("vision") ?? false,
  });
  return toConfiguredProviderChatModel(
    adapter.model,
    adapter.stream,
    options.apiKey ?? "unused",
    createModelFetch({ stripAuthorization: !options.apiKey }),
    maxOutputTokens,
    options,
  );
}

/** 配置模型请求参数，并在支持自定义传输的适配器中保留可公开的连接失败原因。 */
function toConfiguredProviderChatModel<TApi extends Api>(
  model: Model<TApi>,
  modelStream: StreamFunction<TApi, SimpleStreamOptions>,
  apiKey: string | undefined,
  modelFetch: FetchFunction | undefined,
  maxOutputTokens: number | undefined,
  configuration: CreateProviderChatModelOptions,
): ConfiguredProviderChatModel {
  const configuredModel = configureModelThinking(
    model,
    configuration.thinkingLevels,
    configuration.thinkingMode,
  );
  return {
    model: configuredModel,
    // Session models use configuration UUIDs; provider requests must retain the external model ID.
    streamSimple: (_requestModel, context, options) => {
      // Pi provider APIs consume prompts and tool declarations from normalized transcripts.
      const normalizedContext = normalizeContext(context);
      const streamOptions = {
        ...options,
        ...(apiKey ? { apiKey } : {}),
        ...(maxOutputTokens && options?.maxTokens === undefined
          ? { maxTokens: maxOutputTokens }
          : {}),
      };
      return modelFetch
        ? streamWithConnectionDiagnostics(
            (fetch) => modelStream(configuredModel, normalizedContext, { ...streamOptions, fetch }),
            modelFetch,
          )
        : modelStream(configuredModel, normalizedContext, streamOptions);
    },
    ...(apiKey ? { apiKey } : {}),
  };
}

function findRequiredCard(type: ChatModelProviderType, cardId: string): ProviderChatModelCard {
  const card = listChatModelCards(type).find(({ id }) => id === cardId);
  if (!card) {
    throw new ModelCardNotFoundError(cardId);
  }
  return card;
}

function numericParameter(value: ModelParameterValue | undefined): number | undefined {
  return typeof value === "number" ? value : undefined;
}
