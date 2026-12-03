import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { hasContinuationPartial } from "@meerkat/protocol";

import type { MeerkatConfigStore } from "../../storage/config-store.js";

/**
 * Decorates Host-local Pi settings reads without persisting runtime policy.
 * Continuations with partial failed output cannot retry or compact, while ordinary retries and
 * Pi's retained-context settings keep their existing behavior.
 * @param session - Pi Session whose public settings accessor is decorated.
 * @param configStore - Latest global configuration and selected model metadata.
 * @param isContinuing - Whether the current Host operation is an explicit continuation.
 * @param isInvalid - Whether the Host has been fenced after a runtime or persistence failure.
 * @returns A cleanup callback restoring Pi's original settings accessors.
 */
export function installOperationPolicy(
  session: AgentSession,
  configStore: MeerkatConfigStore,
  isContinuing: () => boolean,
  isInvalid: () => boolean,
): () => void {
  const settings = session.settingsManager;
  const retry = settings.getRetrySettings;
  const enabled = settings.getRetryEnabled;
  const compaction = settings.getCompactionSettings;
  const retryBlocked = () => {
    const last = session.agent.state.messages.findLast((message) => message.role === "assistant");
    return (
      isInvalid() ||
      (isContinuing() &&
        last?.role === "assistant" &&
        last.stopReason === "error" &&
        hasContinuationPartial(last))
    );
  };
  settings.getRetrySettings = () => {
    const value = retry.call(settings);
    return retryBlocked() ? { ...value, enabled: false } : value;
  };
  settings.getRetryEnabled = () => !retryBlocked() && enabled.call(settings);
  settings.getCompactionSettings = (model) => {
    const selected = model ?? session.model;
    const value = compaction.call(settings, selected);
    const contextLength = selected ? getConfiguredContextLength(configStore, selected) : undefined;
    if (retryBlocked() || !contextLength) return { ...value, enabled: false };
    const triggerPercent = configStore.get().sessionCompaction.triggerPercent;
    return {
      ...value,
      reserveTokens: Math.round((contextLength * (100 - triggerPercent)) / 100),
    };
  };
  return () => {
    settings.getRetrySettings = retry;
    settings.getRetryEnabled = enabled;
    settings.getCompactionSettings = compaction;
  };
}

/** Uses persisted model metadata so adapter fallback windows cannot enable auto-compaction. */
function getConfiguredContextLength(
  configStore: MeerkatConfigStore,
  model: { readonly provider: string; readonly id: string },
): number | undefined {
  const provider = configStore.get().models.providers[model.provider];
  if (provider?.type !== "chat") return undefined;
  return provider.models[model.id]?.contextLength;
}
