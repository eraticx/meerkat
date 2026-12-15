import type { InlineExtension } from "@earendil-works/pi-coding-agent";

import type { SessionModelRuntime } from "./model-runtime.js";

/**
 * Overrides Pi's `model` system prompt section with the configured external model ID and provider
 * display name so Meerkat's internal configuration UUIDs are not exposed to the model.
 * @param models - Session model runtime resolving human-readable external model identity.
 * @returns One hidden runtime extension updating `sections.model` before each agent run.
 */
export function createPromptModelSectionExtension(models: SessionModelRuntime): InlineExtension {
  return {
    name: "meerkat-prompt-model-section",
    hidden: true,
    factory: (pi) => {
      pi.on("before_agent_start", (event, ctx) => {
        const current = ctx.model;
        if (!current) return;
        const identity = models.resolvePromptModelIdentity(current.provider, current.id);
        if (!identity) return;
        const details =
          identity.name === identity.id
            ? `provider: ${identity.provider}`
            : `id: ${identity.id}, provider: ${identity.provider}`;
        event.systemPromptOptions.sections["model"] =
          `You are powered by the model ${identity.name} (${details}).`;
      });
    },
  };
}
