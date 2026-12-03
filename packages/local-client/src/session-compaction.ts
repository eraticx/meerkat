import {
  sessionCompactionSettingsSchema,
  updateSessionCompactionSettingsRequestSchema,
  type SessionCompactionSettings,
  type UpdateSessionCompactionSettingsRequest,
} from "@meerkat/protocol";

import { request } from "./connection.js";

/**
 * Loads the current global automatic-compaction preference.
 * @param signal - Cancels a settings read when its view is disposed.
 * @returns Backend's schema-validated settings for the active environment.
 * @throws On transport, Backend or response-validation failure.
 */
export async function getSessionCompactionSettings(
  signal?: AbortSignal,
): Promise<SessionCompactionSettings> {
  const response = await request(
    "/api/session-compaction-settings",
    signal ? { signal } : undefined,
  );
  return sessionCompactionSettingsSchema.parse(await response.json());
}

/**
 * Replaces the global automatic-compaction preference.
 * @param input - Complete settings object; the trigger must be an integer from 50 through 95.
 * @returns The value confirmed by Backend after persistence succeeds.
 * @throws On input-validation, transport, Backend or response-validation failure.
 */
export async function updateSessionCompactionSettings(
  input: UpdateSessionCompactionSettingsRequest,
): Promise<SessionCompactionSettings> {
  const response = await request("/api/session-compaction-settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(updateSessionCompactionSettingsRequestSchema.parse(input)),
  });
  return sessionCompactionSettingsSchema.parse(await response.json());
}
