import { randomBytes, randomUUID } from "node:crypto";

import type {
  Api,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";

import {
  getChatModelThinking,
  getCustomModelParameterSchema,
  getImageProviderAdapter,
  ImageProviderError,
  InvalidImageModelProfileError,
  listChatModelCards,
  listProviderModels,
  ProviderModelDiscoveryError,
} from "@meerkat/model-providers";
import {
  getModelProviderType,
  getVideoModelEndpoint,
  isChatModelEndpoint,
  listModelProviderModelCardsResponseSchema,
  type CreateModelProviderModelRequest,
  type CreateModelProviderRequest,
  type LastUsedModel,
  type ListModelProviderModelCardsResponse,
  type ModelProvider,
  type ModelProviderAvailableModel,
  type ModelProviderDetail,
  type ModelProviderModel,
  type ModelEndpointType,
  type ModelThinkingMetadata,
  type ModelReference,
  type QuickModelSettings,
  type UnavailableModelProvider,
  type UpdateModelProviderModelRequest,
  type UpdateModelProviderRequest,
} from "@meerkat/protocol";

import type { MeerkatConfig } from "../storage/config.js";
import type { MeerkatConfigStore } from "../storage/config-store.js";
import { createConfiguredChatClient } from "./chat-client.js";
import { hasValidVideoConnection, videoAdapterForEndpoint } from "./video-configuration.js";
import {
  hasModelId,
  InvalidStoredModelConfigurationError,
  toModelProvider,
  toModelProviderDetail,
  toModelProviderModels,
  toStoredModel,
  type StoredProvider,
} from "./values.js";

/** Signals that a model mutation targets a provider that no longer exists. */
export class ModelProviderNotFoundError extends Error {}

/** Signals that a model mutation targets a model that no longer exists. */
export class ModelProviderModelNotFoundError extends Error {}

/** Signals that a provider already contains the requested endpoint/model ID pair. */
export class DuplicateModelProviderModelError extends Error {}

/** Signals that a credential, card or model parameter combination is invalid. */
export class InvalidModelProviderConfigurationError extends Error {}

/** Signals that a model endpoint belongs to a different provider category. */
export class ModelProviderTypeMismatchError extends InvalidModelProviderConfigurationError {}

/** Signals that a provider's standard model endpoint could not be queried safely. */
export class ModelProviderDiscoveryFailedError extends Error {}

/** Pi-native registration and optional Session default from one enabled Meerkat configuration. */
export interface ResolvedSessionModel extends Pick<ModelProviderModel, "defaultThinkingLevel"> {
  readonly providerId: string;
  readonly modelId: string;
  readonly model: Model<Api>;
  readonly streamSimple: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
  readonly apiKey?: string;
  readonly capabilities: readonly ("vision" | "reasoning" | "tools")[];
}

/** Owns persisted credentials/models and resolves provider adapters for Pi Sessions. */
export class ModelProviderService {
  private config: MeerkatConfig;
  private pendingMutation: Promise<void> = Promise.resolve();

  public constructor(private readonly configStore: MeerkatConfigStore) {
    this.config = configStore.get();
  }

  /**
   * Returns configured providers without exposing stored credential secrets.
   *
   * @returns Providers in persisted insertion order with credential presence metadata.
   */
  public listProviders(): ModelProvider[] {
    return Object.entries(this.config.models.providers).map(([id, provider]) =>
      toModelProvider(id, provider),
    );
  }

  /** @returns 用于管理页展示的未加载配置摘要。 */
  public listUnavailableProviders(): UnavailableModelProvider[] {
    return this.configStore.listUnavailableProviders();
  }

  /**
   * 删除无法加载的配置，等待配置文件写入。
   * @param id 管理列表返回的删除 ID。
   * @throws {ModelProviderNotFoundError} 条目不存在时抛出。
   */
  public async deleteUnavailableProvider(id: string): Promise<void> {
    if (!(await this.configStore.deleteUnavailableProvider(id))) {
      throw new ModelProviderNotFoundError();
    }
  }

  /**
   * Returns one provider including its secret for the explicit edit flow.
   *
   * @param providerId - Stable configured provider UUID.
   * @returns Sensitive provider details, or null when the provider does not exist.
   */
  public getProvider(providerId: string): ModelProviderDetail | null {
    const provider = this.config.models.providers[providerId];
    return provider ? toModelProviderDetail(providerId, provider) : null;
  }

  /**
   * Returns configured models in persisted insertion order.
   *
   * @param providerId - Stable configured provider UUID.
   * @returns Public model values, or null when the provider does not exist.
   */
  public listModels(providerId: string): ModelProviderModel[] | null {
    const provider = this.config.models.providers[providerId];
    return provider ? toModelProviderModels(provider.models, provider.imageProvider) : null;
  }

  /**
   * Returns model cards and constraints for the selected model endpoint.
   *
   * @param providerId - Stable configured provider UUID.
   * @param endpointType - Protocol selected within the provider's category.
   * @returns Category-specific catalog fields, or null when the provider does not exist.
   * @throws {ModelProviderTypeMismatchError} When the endpoint belongs to another category.
   */
  public listModelCards(
    providerId: string,
    endpointType: ModelEndpointType,
  ): ListModelProviderModelCardsResponse | null {
    const provider = this.config.models.providers[providerId];
    if (!provider) return null;
    assertProviderEndpointType(provider, endpointType);
    if (endpointType === "openai-images") {
      const adapter = provider.imageProvider
        ? getImageProviderAdapter(provider.imageProvider)
        : undefined;
      return listModelProviderModelCardsResponseSchema.parse({
        modelType: provider.type,
        imageModels: adapter?.presets ?? [],
        ...(adapter?.fallbackSpecification
          ? { fallbackSpecification: adapter.fallbackSpecification }
          : {}),
      });
    }
    if (!isChatModelEndpoint(endpointType))
      return listModelProviderModelCardsResponseSchema.parse({
        modelType: "video",
        videoModels: videoAdapterForEndpoint(endpointType).presets,
      });
    return listModelProviderModelCardsResponseSchema.parse({
      modelType: provider.type,
      cards: listChatModelCards(endpointType),
      customParameterSchema: getCustomModelParameterSchema(endpointType),
    });
  }

  /**
   * Reads Pi prefill for an unsaved external ID without using credentials or making requests.
   * @param providerId - Provider owning the shared connection.
   * @param endpointType - Protocol selected within the provider's category.
   * @param modelId - External model ID used to match Pi metadata.
   * @returns Suggested controls, or null when the provider no longer exists.
   * @throws {ModelProviderTypeMismatchError} When the endpoint belongs to another category.
   */
  public getThinkingMetadata(
    providerId: string,
    endpointType: ModelEndpointType,
    modelId: string,
  ): ModelThinkingMetadata | null {
    const provider = this.config.models.providers[providerId];
    if (!provider) return null;
    assertProviderEndpointType(provider, endpointType);
    if (!isChatModelEndpoint(endpointType)) return { thinkingLevels: [] };
    const { thinkingLevels, thinkingMode } = getChatModelThinking({
      type: endpointType,
      modelId,
      ...(provider.credential.baseURL ? { baseURL: provider.credential.baseURL } : {}),
    });
    return { thinkingLevels, ...(thinkingMode ? { thinkingMode } : {}) };
  }

  /**
   * Queries one credential's standard model-list endpoint without persisting the result.
   *
   * @param providerId - Stable configured provider UUID.
   * @param signal - Cancellation signal tied to the incoming Desktop request.
   * @returns Unique external model IDs in provider response order.
   * @throws {ModelProviderNotFoundError} When the provider does not exist.
   * @throws {ModelProviderDiscoveryFailedError} When the upstream request or response fails.
   */
  public async listAvailableModels(
    providerId: string,
    signal: AbortSignal,
  ): Promise<readonly ModelProviderAvailableModel[]> {
    const provider = this.requireProvider(providerId);
    try {
      return await listProviderModels({
        baseURL: provider.credential.baseURL,
        ...(provider.credential.apiKey ? { apiKey: provider.credential.apiKey } : {}),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof ProviderModelDiscoveryError) {
        throw new ModelProviderDiscoveryFailedError(error.message, { cause: error });
      }
      throw error;
    }
  }

  /**
   * Returns the provider/model pair selected by the most recent chat request.
   *
   * @returns The persisted selection, or null before any model has been used.
   */
  public getLastUsedModel(): LastUsedModel | null {
    return this.config.models.lastUsed;
  }

  /** Returns the saved quick-task reference; null means automatic selection. */
  public getQuickModel(): QuickModelSettings {
    return { quick: this.config.models.quick };
  }

  /**
   * Saves a locally valid enabled chat model, or restores automatic selection with null.
   * @param quick - Stable configured reference; no network request is made during validation.
   * @returns The persisted quick setting without credentials.
   * @throws {InvalidModelProviderConfigurationError} When the new selection is unavailable.
   */
  public async updateQuickModel(quick: ModelReference | null): Promise<QuickModelSettings> {
    return this.runSerializedMutation(async () => {
      if (quick && !this.resolveSessionModel(quick.providerId, quick.modelId)) {
        throw new InvalidModelProviderConfigurationError("Quick model is unavailable");
      }
      await this.persistModels({ ...this.config.models, quick });
      return this.getQuickModel();
    });
  }

  /**
   * Persists one provider credential and returns non-sensitive metadata.
   *
   * @param request - Validated identity and connection, including the selected media service.
   * @returns The created provider with a stable UUID and no API key value.
   * @throws When the configuration cannot be written atomically.
   */
  public async createProvider(request: CreateModelProviderRequest): Promise<ModelProvider> {
    return this.runSerializedMutation(async () => {
      if (request.type === "video" && !hasValidVideoConnection(request.credential))
        throw new InvalidModelProviderConfigurationError(
          "视频服务商需要有效的 HTTPS API 地址和 API Key。",
        );
      const id = randomUUID().replaceAll("-", "");
      const provider: StoredProvider = {
        type: request.type,
        ...(request.imageProvider !== undefined ? { imageProvider: request.imageProvider } : {}),
        ...(request.videoProvider !== undefined ? { videoProvider: request.videoProvider } : {}),
        name: request.name,
        credential: request.credential,
        models: {},
        enabled: request.enabled ?? true,
      };
      await this.persistModels({
        ...this.config.models,
        providers: { ...this.config.models.providers, [id]: provider },
      });
      return toModelProvider(id, provider);
    });
  }

  /**
   * Replaces provider and Credential values while preserving its model collection.
   *
   * @param providerId - Stable configured provider UUID.
   * @param request - Editable values; omitted API keys and media service selections preserve stored values.
   * @returns Updated non-sensitive metadata, or null when the provider does not exist.
   * @throws {InvalidModelProviderConfigurationError} When media specifications, endpoints or credentials conflict with the update.
   */
  public async updateProvider(
    providerId: string,
    request: UpdateModelProviderRequest,
  ): Promise<ModelProvider | null> {
    return this.runSerializedMutation(async () => {
      const current = this.config.models.providers[providerId];
      if (!current) return null;
      if (current.type !== "image" && request.imageProvider !== undefined) {
        throw new InvalidModelProviderConfigurationError("仅图片类型提供商可以配置图片服务商。");
      }
      const imageProvider = request.imageProvider ?? current.imageProvider;
      if (imageProvider && imageProvider !== current.imageProvider) {
        const adapter = getImageProviderAdapter(imageProvider);
        try {
          for (const model of Object.values(current.models)) {
            const identity = { modelId: model.modelId, profileId: model.imageProfileId };
            if (model.imageProfileId) adapter.describeModel(identity);
            for (const size of model.imageSizes ?? []) adapter.resolvePixelSize(identity, size);
          }
        } catch (error) {
          if (error instanceof InvalidImageModelProfileError)
            throw new InvalidModelProviderConfigurationError(
              "已有模型关联了原服务商规格，请先解除关联或新建提供商。",
            );
          if (error instanceof ImageProviderError)
            throw new InvalidModelProviderConfigurationError(
              "已有模型的像素尺寸与新服务商不兼容，请先调整尺寸。",
            );
          throw error;
        }
      }
      if (current.type !== "video" && request.videoProvider !== undefined)
        throw new InvalidModelProviderConfigurationError("仅视频类型提供商可以配置视频服务商。");
      const videoProvider = request.videoProvider ?? current.videoProvider;
      const credential = updateCredential(current.credential, request.credential);
      if (current.type === "video" && !hasValidVideoConnection(credential))
        throw new InvalidModelProviderConfigurationError(
          "视频服务商需要有效的 HTTPS API 地址和 API Key。",
        );
      if (
        !credential.apiKey &&
        Object.values(current.models).some(
          (model) => model.endpointType === "anthropic" || model.endpointType === "google",
        )
      ) {
        throw new InvalidModelProviderConfigurationError("此提供商的原生端点模型需要 API Key。");
      }
      const enabled = request.enabled ?? current.enabled;
      const lastUsed = this.config.models.lastUsed;
      const provider: StoredProvider = {
        type: current.type,
        ...(imageProvider !== undefined ? { imageProvider } : {}),
        ...(videoProvider !== undefined ? { videoProvider } : {}),
        name: request.name,
        credential,
        models: current.models,
        enabled,
      };
      await this.persistModels({
        ...this.config.models,
        lastUsed: !enabled && lastUsed?.providerId === providerId ? null : lastUsed,
        providers: { ...this.config.models.providers, [providerId]: provider },
      });
      return toModelProvider(providerId, provider);
    });
  }

  /**
   * Deletes one provider, all its models and matching last-used/quick references.
   *
   * @param providerId - Stable configured provider UUID.
   * @throws {ModelProviderNotFoundError} When the provider does not exist.
   */
  public async deleteProvider(providerId: string): Promise<void> {
    await this.runSerializedMutation(async () => {
      this.requireProvider(providerId);
      const providers = Object.fromEntries(
        Object.entries(this.config.models.providers).filter(([id]) => id !== providerId),
      );
      const lastUsed = this.config.models.lastUsed;
      await this.persistModels({
        ...this.config.models,
        lastUsed: lastUsed?.providerId === providerId ? null : lastUsed,
        quick:
          this.config.models.quick?.providerId === providerId ? null : this.config.models.quick,
        providers,
      });
    });
  }

  /**
   * Adds one validated catalog-backed or custom model under a provider.
   *
   * @param providerId - Parent provider UUID.
   * @param request - Validated source, card/custom values, parameters and initial state.
   * @returns The created model with a stable configuration ID.
   * @throws {ModelProviderNotFoundError} When the provider does not exist.
   * @throws {DuplicateModelProviderModelError} When the endpoint/model ID pair is duplicated.
   * @throws {InvalidModelProviderConfigurationError} When card or parameter validation fails.
   */
  public async createModel(
    providerId: string,
    request: CreateModelProviderModelRequest,
  ): Promise<ModelProviderModel> {
    return this.runSerializedMutation(async () => {
      const provider = this.requireProvider(providerId);
      const model = resolveStoredModel(provider, request);
      if (hasModelId(provider.models, model.modelId, model.endpointType)) {
        throw new DuplicateModelProviderModelError();
      }
      let id: string;
      do {
        id = randomBytes(8).toString("hex");
      } while (provider.models[id]);
      await this.persistModels({
        ...this.config.models,
        providers: {
          ...this.config.models.providers,
          [providerId]: { ...provider, models: { ...provider.models, [id]: model } },
        },
      });
      return toModelProviderModels(
        { [id]: model },
        provider.imageProvider,
      )[0] as ModelProviderModel;
    });
  }

  /**
   * Replaces one configured model after validating its card and parameter values.
   *
   * @param providerId - Parent provider UUID.
   * @param modelId - Stable model configuration UUID.
   * @param request - Replacement catalog or custom model values.
   * @returns The updated model snapshot.
   * @throws {ModelProviderModelNotFoundError} When the model does not exist.
   */
  public async updateModel(
    providerId: string,
    modelId: string,
    request: UpdateModelProviderModelRequest,
  ): Promise<ModelProviderModel> {
    return this.runSerializedMutation(async () => {
      const provider = this.requireProvider(providerId);
      const current = provider.models[modelId];
      if (!current) throw new ModelProviderModelNotFoundError();
      const model = resolveStoredModel(provider, request, current);
      if (hasModelId(provider.models, model.modelId, model.endpointType, modelId)) {
        throw new DuplicateModelProviderModelError();
      }
      const lastUsed = this.config.models.lastUsed;
      const isChat = isChatModelEndpoint(model.endpointType);
      const clearsLastUsed =
        (!model.enabled || !isChat) &&
        lastUsed?.providerId === providerId &&
        lastUsed.modelId === modelId;
      const quick = this.config.models.quick;
      await this.persistModels({
        ...this.config.models,
        lastUsed: clearsLastUsed ? null : lastUsed,
        quick:
          !isChat && quick?.providerId === providerId && quick.modelId === modelId ? null : quick,
        providers: {
          ...this.config.models.providers,
          [providerId]: {
            ...provider,
            models: { ...provider.models, [modelId]: model },
          },
        },
      });
      return toModelProviderModels(
        { [modelId]: model },
        provider.imageProvider,
      )[0] as ModelProviderModel;
    });
  }

  /**
   * Deletes one configured model and clears matching last-used/quick references.
   *
   * @param providerId - Parent provider UUID.
   * @param modelId - Stable model configuration UUID.
   * @throws {ModelProviderModelNotFoundError} When the model does not exist.
   */
  public async deleteModel(providerId: string, modelId: string): Promise<void> {
    await this.runSerializedMutation(async () => {
      const provider = this.requireProvider(providerId);
      if (!provider.models[modelId]) throw new ModelProviderModelNotFoundError();
      const models = Object.fromEntries(
        Object.entries(provider.models).filter(([id]) => id !== modelId),
      );
      const lastUsed = this.config.models.lastUsed;
      const clearsLastUsed = lastUsed?.providerId === providerId && lastUsed.modelId === modelId;
      const quick = this.config.models.quick;
      await this.persistModels({
        ...this.config.models,
        lastUsed: clearsLastUsed ? null : lastUsed,
        quick: quick?.providerId === providerId && quick.modelId === modelId ? null : quick,
        providers: {
          ...this.config.models.providers,
          [providerId]: { ...provider, models },
        },
      });
    });
  }

  /**
   * Resolves an enabled chat model without recording a selection or making network requests.
   * @param providerId - Stable configured provider ID.
   * @param modelId - Stable internal model configuration ID.
   * @returns A client capturing current model/credential values, or null when unavailable.
   */
  public resolveSessionModel(providerId: string, modelId: string): ResolvedSessionModel | null {
    const provider = this.config.models.providers[providerId];
    const configured = provider?.models[modelId];
    if (
      !provider ||
      provider.type !== "chat" ||
      !configured ||
      !provider.enabled ||
      !configured.enabled ||
      !isChatModelEndpoint(configured.endpointType)
    )
      return null;

    const adapter = createConfiguredChatClient(provider, configured);
    if (!adapter) return null;

    return {
      providerId,
      modelId,
      model: {
        ...adapter.model,
        provider: providerId,
        id: modelId,
        name: configured.label,
      },
      defaultThinkingLevel: configured.defaultThinkingLevel,
      streamSimple: adapter.streamSimple,
      ...(adapter.apiKey ? { apiKey: adapter.apiKey } : {}),
      capabilities: [
        ...configured.capabilities,
        ...(adapter.model.reasoning ? ["reasoning" as const] : []),
      ],
    };
  }

  /**
   * Resolves quick, associated, last-used, then configured-order chat models without writes.
   * @param associated - Optional chat Session model reference used for automatic title selection.
   * @returns A task-local model/configuration snapshot, or null when no usable model exists.
   */
  public resolveQuickTaskModel(associated?: ModelReference): ResolvedSessionModel | null {
    const candidates = [this.config.models.quick, associated, this.config.models.lastUsed];
    const seen = new Set<string>();
    for (const [providerId, provider] of Object.entries(this.config.models.providers)) {
      if (provider.type !== "chat") continue;
      for (const modelId of Object.keys(provider.models)) candidates.push({ providerId, modelId });
    }
    for (const candidate of candidates) {
      if (!candidate) continue;
      const key = `${candidate.providerId}:${candidate.modelId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const resolved = this.resolveSessionModel(candidate.providerId, candidate.modelId);
      if (resolved) return resolved;
    }
    return null;
  }

  /**
   * Resolves one enabled selection and records it as the most recently used model.
   * @param providerId - Provider selected for a Pi Session.
   * @param modelId - Model configuration selected under that provider.
   * @returns Resolved model and capabilities, or null when unavailable or invalid.
   * @throws When the last-used selection cannot be persisted atomically.
   */
  public async selectSessionModel(
    providerId: string,
    modelId: string,
  ): Promise<ResolvedSessionModel | null> {
    return this.runSerializedMutation(async () => {
      const resolved = this.resolveSessionModel(providerId, modelId);
      if (!resolved) return null;
      const lastUsed = this.config.models.lastUsed;
      if (lastUsed?.providerId !== providerId || lastUsed.modelId !== modelId) {
        await this.persistModels({ ...this.config.models, lastUsed: { providerId, modelId } });
      }
      return resolved;
    });
  }

  /**
   * Resolves the most recently used model, falling back to the first enabled model.
   *
   * @returns Resolved agent model, or null when no enabled model is available.
   */
  public async resolveDefaultSessionModel(): Promise<ResolvedSessionModel | null> {
    const lastUsed = this.config.models.lastUsed;
    if (lastUsed) {
      const resolved = await this.selectSessionModel(lastUsed.providerId, lastUsed.modelId);
      if (resolved) return resolved;
    }
    for (const [providerId, provider] of Object.entries(this.config.models.providers)) {
      if (!provider.enabled || provider.type !== "chat") continue;
      for (const [modelId, model] of Object.entries(provider.models)) {
        if (!model.enabled) continue;
        const resolved = await this.selectSessionModel(providerId, modelId);
        if (resolved) return resolved;
      }
    }
    return null;
  }

  private requireProvider(providerId: string): StoredProvider {
    const provider = this.config.models.providers[providerId];
    if (!provider) throw new ModelProviderNotFoundError();
    return provider;
  }

  private async persistModels(models: MeerkatConfig["models"]): Promise<void> {
    this.config = await this.configStore.update((current) => ({ ...current, models }));
  }

  private runSerializedMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const result = this.pendingMutation.then(mutation);
    this.pendingMutation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/** 提供商只限制模型分类，具体协议由各模型选择。 */
function assertProviderEndpointType(
  provider: StoredProvider,
  endpointType: ModelEndpointType,
): void {
  if (getModelProviderType(endpointType) !== provider.type)
    throw new ModelProviderTypeMismatchError("模型端点与提供商的模型类型不匹配。");
}

function resolveStoredModel(
  provider: StoredProvider,
  request: CreateModelProviderModelRequest,
  current?: StoredProvider["models"][string],
) {
  const endpointType =
    request.endpointType ??
    (provider.type === "video"
      ? (current?.endpointType ?? getVideoModelEndpoint(provider.videoProvider ?? "openai"))
      : undefined);
  if (!endpointType) throw new InvalidModelProviderConfigurationError("请指定模型端点类型。");
  assertProviderEndpointType(provider, endpointType);
  try {
    return toStoredModel(provider, { ...request, endpointType }, current);
  } catch (error) {
    if (error instanceof InvalidStoredModelConfigurationError) {
      throw new InvalidModelProviderConfigurationError(error.message, { cause: error });
    }
    throw error;
  }
}

/** Preserves an omitted API key; null explicitly clears it for anonymous endpoints. */
function updateCredential(
  current: StoredProvider["credential"],
  request: UpdateModelProviderRequest["credential"],
): StoredProvider["credential"] {
  const apiKey = request.apiKey === undefined ? current.apiKey : (request.apiKey ?? undefined);
  return { baseURL: request.baseURL, ...(apiKey ? { apiKey } : {}) };
}
