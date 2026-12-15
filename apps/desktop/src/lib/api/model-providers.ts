import {
  createModelProviderModelRequestSchema,
  createModelProviderResponseSchema,
  getModelProviderResponseSchema,
  listModelProviderAvailableModelsResponseSchema,
  listModelProviderModelCardsResponseSchema,
  listModelProviderModelsResponseSchema,
  listModelProvidersResponseSchema,
  listUnavailableModelProvidersResponseSchema,
  modelProviderModelResponseSchema,
  modelThinkingMetadataResponseSchema,
  updateModelProviderResponseSchema,
  type CreateModelProviderModelRequest,
  type CreateModelProviderRequest,
  type ListModelProvidersResponse,
  type ListModelProviderModelCardsResponse,
  type ModelProviderAvailableModel,
  type ModelProvider,
  type ModelProviderDetail,
  type ModelProviderModel,
  type ModelEndpointType,
  type ModelThinkingMetadata,
  type UnavailableModelProvider,
  type UpdateModelProviderModelRequest,
  type UpdateModelProviderRequest,
} from "@meerkat/protocol";

import { request } from "@meerkat/local-client";

/**
 * Loads configured model-provider channels without exposing stored API keys.
 *
 * @param signal - Optional cancellation signal for view disposal.
 * @returns Channels in persisted insertion order and the last-used selection.
 */
export async function listModelProviders(
  signal?: AbortSignal,
): Promise<ListModelProvidersResponse> {
  const response = await request("/api/model-providers", signal ? { signal } : undefined);
  return listModelProvidersResponseSchema.parse(await response.json());
}

/**
 * 读取提供商管理页中无法加载的配置摘要。
 * @param signal 页面卸载时取消请求。
 * @returns 供列表展示和删除确认使用的条目。
 */
export async function listUnavailableModelProviders(
  signal?: AbortSignal,
): Promise<UnavailableModelProvider[]> {
  const response = await request("/api/model-providers/unavailable", {
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  return listUnavailableModelProvidersResponseSchema.parse(await response.json()).providers;
}

/**
 * Loads one configured model provider with its optional stored API key.
 *
 * @param providerId - Public provider UUID selected for editing.
 * @returns Sensitive provider details intended only for the edit form.
 */
export async function getModelProvider(providerId: string): Promise<ModelProviderDetail> {
  const response = await request(`/api/model-providers/${encodeURIComponent(providerId)}`, {
    cache: "no-store",
  });
  return getModelProviderResponseSchema.parse(await response.json()).provider;
}

/**
 * Adds and persists one model-provider channel.
 *
 * @param body - Channel connection values, including an optional plaintext API key.
 * @returns The created channel without the stored API key value.
 */
export async function createModelProvider(
  body: CreateModelProviderRequest,
): Promise<ModelProvider> {
  const response = await request("/api/model-providers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return createModelProviderResponseSchema.parse(await response.json()).provider;
}

/**
 * Replaces editable values on one configured model provider.
 *
 * @param providerId - Public provider UUID.
 * @param body - Editable values; omitted API key preserves it and null clears it.
 * @returns The updated provider without the stored API key value.
 */
export async function updateModelProvider(
  providerId: string,
  body: UpdateModelProviderRequest,
): Promise<ModelProvider> {
  const response = await request(`/api/model-providers/${encodeURIComponent(providerId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return updateModelProviderResponseSchema.parse(await response.json()).provider;
}

/**
 * Permanently deletes one provider, its credential and all configured models.
 *
 * @param providerId - Stable configured provider UUID.
 * @returns A promise that resolves after the Backend confirms deletion.
 */
export async function deleteModelProvider(providerId: string): Promise<void> {
  await request(`/api/model-providers/${encodeURIComponent(providerId)}`, { method: "DELETE" });
}

/**
 * 删除一条无法加载的提供商配置。
 * @param id 当前管理列表返回的删除 ID。
 * @returns Backend 确认保存后完成，删除失败时抛出 API 错误。
 */
export async function deleteUnavailableModelProvider(id: string): Promise<void> {
  await request(`/api/model-providers/unavailable/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/**
 * Lists models configured under one provider.
 *
 * @param providerId - Parent provider UUID.
 * @param signal - Optional cancellation signal for view disposal.
 * @returns Models in persisted insertion order.
 */
export async function listModelProviderModels(
  providerId: string,
  signal?: AbortSignal,
): Promise<ModelProviderModel[]> {
  const response = await request(
    `/api/model-providers/${encodeURIComponent(providerId)}/models`,
    signal ? { signal } : undefined,
  );
  return listModelProviderModelsResponseSchema.parse(await response.json()).models;
}

/**
 * Loads external model IDs from one provider's standard model-list endpoint.
 *
 * @param providerId - Configured provider whose stored credential authenticates the request.
 * @param signal - Optional cancellation signal for view disposal.
 * @returns Unique provider model IDs without persisting them.
 */
export async function listModelProviderAvailableModels(
  providerId: string,
  signal?: AbortSignal,
): Promise<ModelProviderAvailableModel[]> {
  const response = await request(
    `/api/model-providers/${encodeURIComponent(providerId)}/available-models`,
    signal ? { signal } : undefined,
  );
  return listModelProviderAvailableModelsResponseSchema.parse(await response.json()).models;
}

/**
 * Loads the category-specific model catalog for a selected endpoint.
 *
 * @param providerId - Configured provider whose models are being edited.
 * @param endpointType - Request protocol selected for the model.
 * @param signal - Optional cancellation signal for view disposal.
 * @returns Chat cards and parameter constraints, image presets, or the video category alone.
 */
export async function listModelProviderModelCards(
  providerId: string,
  endpointType: ModelEndpointType,
  signal?: AbortSignal,
): Promise<ListModelProviderModelCardsResponse> {
  const response = await request(
    `/api/model-providers/${encodeURIComponent(providerId)}/model-cards?${new URLSearchParams({ endpointType })}`,
    signal ? { signal } : undefined,
  );
  return listModelProviderModelCardsResponseSchema.parse(await response.json());
}

/**
 * Reads local Pi prefill for an unsaved model ID without making an upstream model request.
 * @param providerId - Configured provider owning the shared connection.
 * @param modelId - External model ID in its original namespace.
 * @param endpointType - Protocol used to resolve Pi thinking defaults.
 * @param signal - Optional cancellation when the form target changes.
 * @returns Suggested levels and Anthropic mode, independent of saved model overrides.
 */
export async function getModelThinkingMetadata(
  providerId: string,
  modelId: string,
  endpointType: ModelEndpointType,
  signal?: AbortSignal,
): Promise<ModelThinkingMetadata> {
  const query = new URLSearchParams({ modelId, endpointType });
  const response = await request(
    `/api/model-providers/${encodeURIComponent(providerId)}/thinking-metadata?${query}`,
    signal ? { signal } : undefined,
  );
  return modelThinkingMetadataResponseSchema.parse(await response.json());
}

/**
 * Adds one model under a configured provider.
 *
 * @param providerId - Parent provider UUID.
 * @param body - External model ID, context length, capabilities and enabled state.
 * @returns The created model with its stable UUID.
 */
export async function createModelProviderModel(
  providerId: string,
  body: CreateModelProviderModelRequest,
): Promise<ModelProviderModel> {
  const validatedBody = createModelProviderModelRequestSchema.parse(body);
  const response = await request(`/api/model-providers/${encodeURIComponent(providerId)}/models`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(validatedBody),
  });
  return modelProviderModelResponseSchema.parse(await response.json()).model;
}

/**
 * Replaces editable values on one configured model.
 *
 * @param providerId - Parent provider UUID.
 * @param modelId - Stable configured model ID.
 * @param body - External model ID, context length, capabilities and enabled state.
 * @returns The updated model.
 */
export async function updateModelProviderModel(
  providerId: string,
  modelId: string,
  body: UpdateModelProviderModelRequest,
): Promise<ModelProviderModel> {
  const response = await request(
    `/api/model-providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  return modelProviderModelResponseSchema.parse(await response.json()).model;
}

/**
 * Permanently deletes one configured model.
 *
 * @param providerId - Parent provider UUID.
 * @param modelId - Stable configured model ID.
 * @returns A promise that resolves after the Backend confirms deletion.
 */
export async function deleteModelProviderModel(providerId: string, modelId: string): Promise<void> {
  await request(
    `/api/model-providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`,
    { method: "DELETE" },
  );
}
