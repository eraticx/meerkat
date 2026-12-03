import {
  personalizationSettingsSchema,
  updatePersonalizationSettingsRequestSchema,
  type PersonalizationSettings,
  type UpdatePersonalizationSettingsRequest,
} from "@meerkat/protocol";

import { request } from "@meerkat/local-client";

/**
 * Loads the active environment's global AGENTS.md content.
 *
 * @param signal - Optional cancellation signal for view disposal.
 * @returns The exact persisted personalization content.
 */
export async function getPersonalizationSettings(
  signal?: AbortSignal,
): Promise<PersonalizationSettings> {
  const response = await request("/api/personalization", signal ? { signal } : undefined);
  return personalizationSettingsSchema.parse(await response.json());
}

/**
 * Replaces the active environment's complete global AGENTS.md content.
 *
 * @param input - Exact system prompt text to persist.
 * @returns The content confirmed by Backend after the write succeeds.
 */
export async function updatePersonalizationSettings(
  input: UpdatePersonalizationSettingsRequest,
): Promise<PersonalizationSettings> {
  const response = await request("/api/personalization", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(updatePersonalizationSettingsRequestSchema.parse(input)),
  });
  return personalizationSettingsSchema.parse(await response.json());
}
