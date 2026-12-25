import { hasApi, type Api, type Model } from "@earendil-works/pi-ai";
import { getBuiltinModels, getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";

const catalog = getBuiltinProviders().flatMap<Model<Api>>((provider) => getBuiltinModels(provider));
const thinkingCompatKeys = {
  "anthropic-messages": ["forceAdaptiveThinking", "allowEmptySignature"],
  "google-generative-ai": ["thinkingConfig", "requiresToolCallId", "supportsStrictMode"],
  "openai-completions": [
    "supportsReasoningEffort",
    "thinkingFormat",
    "chatTemplateKwargs",
    "chatTemplateArgs",
    "thinkingTokenBudgetField",
    "supportsThinkingTokenBudget",
    "requiresThinkingAsText",
    "requiresReasoningContentOnAssistantMessages",
  ],
} as const;

/**
 * Reads thinking metadata from Pi without credentials or network requests.
 * Model IDs are matched by their final slash-separated segment within the request protocol.
 * Provider and endpoint matches select the relevant metadata when available; proxies still match.
 * Compatible wire-format overrides are inherited only for a matching endpoint so Pi can otherwise
 * detect the format from the configured connection. Unknown IDs expose no thinking controls.
 */
export function resolvePiThinking<TApi extends Api>(
  api: TApi,
  modelId: string,
  connection: { readonly provider?: string; readonly baseURL?: string },
): Pick<Model<TApi>, "reasoning" | "thinkingLevelMap" | "compat"> {
  const modelName = modelId.split("/").at(-1);
  if (!modelName) return { reasoning: false };
  const candidates = catalog.filter(
    (entry): entry is Model<TApi> => hasApi(entry, api) && entry.id.split("/").at(-1) === modelName,
  );
  const model =
    candidates.find((entry) =>
      connection.provider
        ? entry.provider === connection.provider
        : sameEndpoint(entry.baseUrl, connection.baseURL),
    ) ?? candidates[0];
  if (!model) return { reasoning: false };

  const keys =
    api !== "openai-completions" || sameEndpoint(model.baseUrl, connection.baseURL)
      ? thinkingCompatKeys[api as keyof typeof thinkingCompatKeys]
      : undefined;
  const compat =
    model.compat && keys
      ? (Object.fromEntries(
          Object.entries(model.compat).filter(([key]) => keys.some((allowed) => allowed === key)),
        ) as unknown as Model<TApi>["compat"])
      : undefined;
  return {
    reasoning: model.reasoning,
    ...(model.thinkingLevelMap ? { thinkingLevelMap: { ...model.thinkingLevelMap } } : {}),
    ...(compat ? { compat } : {}),
  };
}

/** Compares API roots only to select endpoint-specific metadata, never to reject a model name. */
function sameEndpoint(catalogURL: string, configuredURL: string | undefined): boolean {
  if (!configuredURL) return false;
  try {
    const catalogEndpoint = new URL(catalogURL);
    const configuredEndpoint = new URL(configuredURL);
    return (
      catalogEndpoint.origin === configuredEndpoint.origin &&
      catalogEndpoint.pathname.replace(/\/+$/, "") ===
        configuredEndpoint.pathname.replace(/\/+$/, "")
    );
  } catch {
    return false;
  }
}
