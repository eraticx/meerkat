import {
  createProviderChatModel,
  InvalidModelParametersError,
  ModelCardNotFoundError,
  type ConfiguredProviderChatModel,
} from "@meerkat/model-providers";
import {
  isChatModelEndpoint,
  type ModelProviderDetail,
  type ModelProviderModel,
} from "@meerkat/protocol";

type ChatConfiguration = Pick<
  ModelProviderModel,
  | "enabled"
  | "endpointType"
  | "modelId"
  | "contextLength"
  | "outputLength"
  | "capabilities"
  | "thinkingLevels"
  | "thinkingMode"
  | "source"
  | "cardId"
  | "parameters"
>;

/**
 * 从调用方已捕获的配置创建文本客户端，不选择模型、不写配置或创建 Session。
 * 文本推理默认使用 Meerkat 的 User-Agent，不改变提供商归属或显式请求头。
 * @param provider - 同一次读取的提供商状态和运行时凭证。
 * @param configured - 所选配置；模型身份和历史应使用同一次读取的数据。
 * @returns 捕获实际模型与参数的客户端；配置缺失、禁用或无效时返回 null。
 */
export function createConfiguredChatClient(
  provider: Pick<ModelProviderDetail, "type" | "enabled"> & {
    credential: { baseURL: string; apiKey?: string | undefined };
  },
  configured: ChatConfiguration | undefined,
): ConfiguredProviderChatModel | null {
  if (
    provider.type !== "chat" ||
    !provider.enabled ||
    !configured?.enabled ||
    !isChatModelEndpoint(configured.endpointType) ||
    (configured.source === "catalog" && !configured.cardId)
  )
    return null;
  try {
    const client = createProviderChatModel({
      type: configured.endpointType,
      ...(provider.credential.baseURL ? { baseURL: provider.credential.baseURL } : {}),
      ...(provider.credential.apiKey ? { apiKey: provider.credential.apiKey } : {}),
      modelId: configured.modelId,
      ...(configured.contextLength ? { contextLength: configured.contextLength } : {}),
      ...(configured.outputLength ? { outputLength: configured.outputLength } : {}),
      capabilities: configured.capabilities.filter((capability) => capability !== "reasoning"),
      thinkingLevels: configured.thinkingLevels,
      ...(configured.thinkingMode ? { thinkingMode: configured.thinkingMode } : {}),
      ...(configured.source === "catalog" && configured.cardId
        ? { cardId: configured.cardId }
        : {}),
      parameters: configured.parameters,
    });
    return {
      ...client,
      streamSimple: (model, context, options) =>
        client.streamSimple(model, context, {
          ...options,
          identity: { ...options?.identity, userAgent: { custom: "Meerkat" } },
        }),
    };
  } catch (error) {
    if (error instanceof InvalidModelParametersError || error instanceof ModelCardNotFoundError)
      return null;
    throw error;
  }
}
