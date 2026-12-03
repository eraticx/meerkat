import {
  quickModelResponseSchema,
  updateQuickModelRequestSchema,
  type QuickModelSettings,
} from "@meerkat/protocol";
import { request } from "@meerkat/local-client";

/**
 * Loads the saved quick-task reference without credentials; null means automatic.
 * @param signal - Optional cancellation for page disposal.
 * @returns The validated saved setting; rejects on transport or response validation failure.
 */
export async function getQuickModel(signal?: AbortSignal): Promise<QuickModelSettings> {
  const response = await request("/api/quick-model", signal ? { signal } : undefined);
  return quickModelResponseSchema.parse(await response.json());
}

/**
 * Saves a quick-task reference using local validation without invoking a model.
 * @param body - Stable configured reference, or null to restore automatic selection.
 * @returns The persisted setting; rejects when the selection is invalid or saving fails.
 */
export async function updateQuickModel(body: QuickModelSettings): Promise<QuickModelSettings> {
  const response = await request("/api/quick-model", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(updateQuickModelRequestSchema.parse(body)),
  });
  return quickModelResponseSchema.parse(await response.json());
}
