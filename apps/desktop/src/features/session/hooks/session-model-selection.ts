import type {
  LastUsedModel,
  ModelProvider,
  ModelProviderModel,
  PiThinkingLevel,
} from "@meerkat/protocol";

/** Enabled provider/model pair available to the Session composer. */
export interface AvailableSessionModel {
  readonly provider: ModelProvider;
  readonly model: ModelProviderModel;
}

/** Flattens enabled providers and models in their configured display order. */
export function availableSessionModels(
  providers: readonly ModelProvider[],
): AvailableSessionModel[] {
  return providers.flatMap((provider) =>
    provider.enabled && provider.type === "chat"
      ? provider.models
          .filter(({ enabled, type }) => enabled && type === "chat")
          .map((model) => ({ provider, model }))
      : [],
  );
}

/** Resolves a usable initial model from the saved choice or the first enabled model. */
export function resolveInitialModel(
  providers: readonly ModelProvider[],
  lastUsed: LastUsedModel | null,
): LastUsedModel | null {
  if (
    lastUsed &&
    providers.some(
      (provider) =>
        provider.id === lastUsed.providerId &&
        provider.enabled &&
        provider.type === "chat" &&
        provider.models.some(
          ({ id, enabled, type }) => id === lastUsed.modelId && enabled && type === "chat",
        ),
    )
  ) {
    return lastUsed;
  }
  const provider = providers.find(
    ({ enabled, type, models }) =>
      enabled && type === "chat" && models.some((model) => model.enabled && model.type === "chat"),
  );
  const model = provider?.models.find(({ enabled, type }) => enabled && type === "chat");
  return provider && model ? { providerId: provider.id, modelId: model.id } : null;
}

/**
 * Resolves a selected chat model’s thinking controls and configured default.
 * @param providers - Current provider configurations.
 * @param selection - The selected configured model, or null before selection.
 * @returns A default if configured, and menu levels only when reasoning can be enabled.
 */
export function resolveModelThinkingSettings(
  providers: readonly ModelProvider[],
  selection: LastUsedModel | null,
): {
  readonly thinkingLevels: readonly PiThinkingLevel[];
  readonly defaultThinkingLevel: PiThinkingLevel | undefined;
} {
  const provider = providers.find(
    ({ id, type }) => id === selection?.providerId && type === "chat",
  );
  const model = provider?.models.find(({ id }) => id === selection?.modelId);
  const levels = model?.thinkingLevels ?? [];
  return {
    thinkingLevels: levels.some((level) => level !== "off") ? levels : [],
    defaultThinkingLevel: model?.defaultThinkingLevel,
  };
}
