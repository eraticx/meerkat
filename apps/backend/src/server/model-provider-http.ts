import type { IncomingMessage } from "node:http";

import {
  createModelProviderModelRequestSchema,
  createModelProviderRequestSchema,
  createModelProviderResponseSchema,
  getModelProviderResponseSchema,
  listModelProviderAvailableModelsResponseSchema,
  listModelProviderModelCardsResponseSchema,
  listModelProviderModelsResponseSchema,
  listModelProvidersResponseSchema,
  listUnavailableModelProvidersResponseSchema,
  modelProviderModelResponseSchema,
  modelProviderModelSchema,
  modelThinkingMetadataResponseSchema,
  modelProviderSchema,
  modelEndpointTypeSchema,
  type ModelEndpointType,
  quickModelResponseSchema,
  updateQuickModelRequestSchema,
  updateModelProviderModelRequestSchema,
  updateModelProviderRequestSchema,
  updateModelProviderResponseSchema,
} from "@meerkat/protocol";

import { ApiServiceError } from "./errors.js";
import {
  DuplicateModelProviderModelError,
  InvalidModelProviderConfigurationError,
  ModelProviderDiscoveryFailedError,
  ModelProviderModelNotFoundError,
  ModelProviderNotFoundError,
  ModelProviderTypeMismatchError,
  type ModelProviderService,
} from "../model/configure.js";
import { readJsonBody } from "./read-json-body.js";

type ModelProviderHttpResult =
  { readonly status: 200 | 201; readonly body: unknown } | { readonly status: 204 };

const MODEL_DISCOVERY_TIMEOUT_MS = 15_000;

/**
 * Handles model-provider HTTP resources when the request matches this domain.
 *
 * @param service - Persisted model-provider coordinator.
 * @param request - Incoming loopback HTTP request.
 * @param url - Parsed request URL.
 * @returns A validated JSON response, or null when the route belongs elsewhere.
 */
export async function handleModelProviderRequest(
  service: ModelProviderService,
  request: IncomingMessage,
  url: URL,
): Promise<ModelProviderHttpResult | null> {
  if (url.pathname === "/api/quick-model") {
    if (request.method === "GET") {
      return { status: 200, body: quickModelResponseSchema.parse(service.getQuickModel()) };
    }
    if (request.method === "PATCH") {
      const parsed = updateQuickModelRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) {
        throw new ApiServiceError("INVALID_REQUEST", "快速模型配置格式无效。");
      }
      try {
        return {
          status: 200,
          body: quickModelResponseSchema.parse(await service.updateQuickModel(parsed.data.quick)),
        };
      } catch (error) {
        if (error instanceof InvalidModelProviderConfigurationError) {
          throw new ApiServiceError("INVALID_REQUEST", "请选择已启用且配置有效的对话模型。");
        }
        throw error;
      }
    }
  }

  if (request.method === "GET" && url.pathname === "/api/model-providers") {
    return {
      status: 200,
      body: listModelProvidersResponseSchema.parse({
        providers: service.listProviders(),
        lastUsedModel: service.getLastUsedModel(),
      }),
    };
  }

  if (request.method === "POST" && url.pathname === "/api/model-providers") {
    const parsedRequest = createModelProviderRequestSchema.safeParse(await readJsonBody(request));
    if (!parsedRequest.success) {
      throw new ApiServiceError("INVALID_REQUEST", "模型提供商配置格式无效。");
    }
    try {
      const provider = await service.createProvider(parsedRequest.data);
      return {
        status: 201,
        body: createModelProviderResponseSchema.parse({ provider }),
      };
    } catch (error) {
      throwModelMutationError(error);
    }
  }

  const modelCardsRoute = /^\/api\/model-providers\/([^/]+)\/model-cards$/.exec(url.pathname);
  if (modelCardsRoute && request.method === "GET") {
    const providerId = modelCardsRoute[1] ?? "";
    requireProviderId(providerId);
    try {
      const catalog = service.listModelCards(providerId, requireEndpointType(url));
      if (!catalog) {
        throw new ApiServiceError("MODEL_PROVIDER_NOT_FOUND", "模型提供商不存在或已被删除。");
      }
      return {
        status: 200,
        body: listModelProviderModelCardsResponseSchema.parse(catalog),
      };
    } catch (error) {
      throwModelMutationError(error);
    }
  }

  const thinkingRoute = /^\/api\/model-providers\/([^/]+)\/thinking-metadata$/.exec(url.pathname);
  if (thinkingRoute && request.method === "GET") {
    const providerId = thinkingRoute[1] ?? "";
    requireProviderId(providerId);
    const modelId = modelProviderModelSchema.shape.modelId.safeParse(
      url.searchParams.get("modelId"),
    );
    if (!modelId.success) throw new ApiServiceError("INVALID_REQUEST", "模型 ID 格式无效。");
    try {
      const metadata = service.getThinkingMetadata(
        providerId,
        requireEndpointType(url),
        modelId.data,
      );
      if (!metadata)
        throw new ApiServiceError("MODEL_PROVIDER_NOT_FOUND", "模型提供商不存在或已被删除。");
      return { status: 200, body: modelThinkingMetadataResponseSchema.parse(metadata) };
    } catch (error) {
      throwModelMutationError(error);
    }
  }

  const availableModelsRoute = /^\/api\/model-providers\/([^/]+)\/available-models$/.exec(
    url.pathname,
  );
  if (availableModelsRoute && request.method === "GET") {
    const providerId = availableModelsRoute[1] ?? "";
    requireProviderId(providerId);
    const requestController = new AbortController();
    const timeoutSignal = AbortSignal.timeout(MODEL_DISCOVERY_TIMEOUT_MS);
    const abortRequest = () => requestController.abort();
    request.once("aborted", abortRequest);
    try {
      const models = await service.listAvailableModels(
        providerId,
        AbortSignal.any([requestController.signal, timeoutSignal]),
      );
      return {
        status: 200,
        body: listModelProviderAvailableModelsResponseSchema.parse({ models }),
      };
    } catch (error) {
      if (requestController.signal.aborted) {
        throw new ApiServiceError("MODEL_REQUEST_FAILED", "模型获取已取消。");
      }
      if (timeoutSignal.aborted) {
        throw new ApiServiceError("MODEL_REQUEST_FAILED", "模型获取超时，请稍后重试。");
      }
      throwModelDiscoveryError(error);
    } finally {
      request.off("aborted", abortRequest);
    }
  }

  const modelCollectionRoute = /^\/api\/model-providers\/([^/]+)\/models$/.exec(url.pathname);
  if (modelCollectionRoute && (request.method === "GET" || request.method === "POST")) {
    const providerId = modelCollectionRoute[1] ?? "";
    requireProviderId(providerId);

    if (request.method === "GET") {
      const models = service.listModels(providerId);
      if (!models) {
        throw new ApiServiceError("MODEL_PROVIDER_NOT_FOUND", "模型提供商不存在或已被删除。");
      }
      return {
        status: 200,
        body: listModelProviderModelsResponseSchema.parse({ models }),
      };
    }

    const parsedRequest = createModelProviderModelRequestSchema.safeParse(
      await readJsonBody(request),
    );
    if (!parsedRequest.success) {
      throw new ApiServiceError("INVALID_REQUEST", "模型配置格式无效。");
    }
    try {
      const model = await service.createModel(providerId, parsedRequest.data);
      return {
        status: 201,
        body: modelProviderModelResponseSchema.parse({ model }),
      };
    } catch (error) {
      throwModelMutationError(error);
    }
  }

  const modelRoute = /^\/api\/model-providers\/([^/]+)\/models\/([^/]+)$/.exec(url.pathname);
  if (modelRoute && (request.method === "PATCH" || request.method === "DELETE")) {
    const providerId = modelRoute[1] ?? "";
    const modelId = modelRoute[2] ?? "";
    requireProviderId(providerId);
    if (!modelProviderModelSchema.shape.id.safeParse(modelId).success) {
      throw new ApiServiceError("INVALID_REQUEST", "模型 ID 格式无效。");
    }

    try {
      if (request.method === "DELETE") {
        await service.deleteModel(providerId, modelId);
        return { status: 204 };
      }

      const parsedRequest = updateModelProviderModelRequestSchema.safeParse(
        await readJsonBody(request),
      );
      if (!parsedRequest.success) {
        throw new ApiServiceError("INVALID_REQUEST", "模型配置格式无效。");
      }
      const model = await service.updateModel(providerId, modelId, parsedRequest.data);
      return {
        status: 200,
        body: modelProviderModelResponseSchema.parse({ model }),
      };
    } catch (error) {
      throwModelMutationError(error);
    }
  }

  if (request.method === "GET" && url.pathname === "/api/model-providers/unavailable") {
    return {
      status: 200,
      body: listUnavailableModelProvidersResponseSchema.parse({
        providers: service.listUnavailableProviders(),
      }),
    };
  }

  const unavailableRoute = /^\/api\/model-providers\/unavailable\/([^/]+)$/.exec(url.pathname);
  if (unavailableRoute && request.method === "DELETE") {
    const id = unavailableRoute[1] ?? "";
    requireProviderId(id);
    try {
      await service.deleteUnavailableProvider(id);
      return { status: 204 };
    } catch (error) {
      throwModelMutationError(error);
    }
  }

  const providerRoute = /^\/api\/model-providers\/([^/]+)$/.exec(url.pathname);
  if (
    !providerRoute ||
    (request.method !== "GET" && request.method !== "PATCH" && request.method !== "DELETE")
  ) {
    return null;
  }

  const providerId = providerRoute[1] ?? "";
  requireProviderId(providerId);

  if (request.method === "DELETE") {
    try {
      await service.deleteProvider(providerId);
      return { status: 204 };
    } catch (error) {
      throwModelMutationError(error);
    }
  }

  if (request.method === "GET") {
    const provider = service.getProvider(providerId);
    if (!provider) {
      throw new ApiServiceError("MODEL_PROVIDER_NOT_FOUND", "模型提供商不存在或已被删除。");
    }
    return {
      status: 200,
      body: getModelProviderResponseSchema.parse({ provider }),
    };
  }

  const parsedRequest = updateModelProviderRequestSchema.safeParse(await readJsonBody(request));
  if (!parsedRequest.success) {
    throw new ApiServiceError("INVALID_REQUEST", "模型提供商配置格式无效。");
  }

  let provider;
  try {
    provider = await service.updateProvider(providerId, parsedRequest.data);
  } catch (error) {
    throwModelMutationError(error);
  }
  if (!provider) {
    throw new ApiServiceError("MODEL_PROVIDER_NOT_FOUND", "模型提供商不存在或已被删除。");
  }
  return {
    status: 200,
    body: updateModelProviderResponseSchema.parse({ provider }),
  };
}

/** Validates the model-level protocol used for local catalog and thinking metadata. */
function requireEndpointType(url: URL): ModelEndpointType {
  const parsed = modelEndpointTypeSchema.safeParse(url.searchParams.get("endpointType"));
  if (!parsed.success) throw new ApiServiceError("INVALID_REQUEST", "模型端点类型无效。");
  return parsed.data;
}

function requireProviderId(providerId: string): void {
  if (!modelProviderSchema.shape.id.safeParse(providerId).success) {
    throw new ApiServiceError("INVALID_REQUEST", "模型提供商 ID 格式无效。");
  }
}

function throwModelMutationError(error: unknown): never {
  if (error instanceof ModelProviderNotFoundError) {
    throw new ApiServiceError("MODEL_PROVIDER_NOT_FOUND", "模型提供商不存在或已被删除。");
  }
  if (error instanceof ModelProviderModelNotFoundError) {
    throw new ApiServiceError("MODEL_NOT_FOUND", "模型不存在或已被删除。");
  }
  if (error instanceof DuplicateModelProviderModelError) {
    throw new ApiServiceError(
      "INVALID_REQUEST",
      "同一提供商下不能配置端点类型和模型 ID 均相同的模型。",
    );
  }
  if (error instanceof ModelProviderTypeMismatchError) {
    throw new ApiServiceError("INVALID_REQUEST", "模型端点与提供商的模型类型不匹配。");
  }
  if (error instanceof InvalidModelProviderConfigurationError) {
    throw new ApiServiceError("INVALID_REQUEST", "模型卡、凭证或参数配置无效。");
  }
  throw error;
}

function throwModelDiscoveryError(error: unknown): never {
  if (error instanceof ModelProviderNotFoundError) {
    throw new ApiServiceError("MODEL_PROVIDER_NOT_FOUND", "模型提供商不存在或已被删除。");
  }
  if (error instanceof ModelProviderDiscoveryFailedError) {
    throw new ApiServiceError("MODEL_REQUEST_FAILED", "无法从提供商获取模型列表。");
  }
  throw error;
}
