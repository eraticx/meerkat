import {
  createCommandPermissionRuleRequestSchema,
  createCommandPermissionRuleResponseSchema,
  listCommandPermissionRulesResponseSchema,
  updateCommandPermissionRuleRequestSchema,
  updateCommandPermissionRuleResponseSchema,
  type CommandPermissionRule,
  type CreateCommandPermissionRuleRequest,
  type UpdateCommandPermissionRuleRequest,
} from "@meerkat/protocol";

import { request } from "@meerkat/local-client";

/**
 * Loads all globally allowed command prefixes.
 *
 * @param signal - Optional cancellation signal for view disposal.
 * @returns Rules in persisted creation order.
 */
export async function listCommandPermissionRules(
  signal?: AbortSignal,
): Promise<CommandPermissionRule[]> {
  const response = await request("/api/command-permissions", signal ? { signal } : undefined);
  return listCommandPermissionRulesResponseSchema.parse(await response.json()).rules;
}

/**
 * Adds one manually maintained command prefix.
 *
 * @param body - Shell text containing exactly one safe simple command.
 * @returns Newly created command-prefix rule.
 */
export async function createCommandPermissionRule(
  body: CreateCommandPermissionRuleRequest,
): Promise<CommandPermissionRule> {
  const response = await request("/api/command-permissions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(createCommandPermissionRuleRequestSchema.parse(body)),
  });
  return createCommandPermissionRuleResponseSchema.parse(await response.json()).rule;
}

/**
 * Replaces one persisted command prefix.
 *
 * @param ruleId - Stable rule UUID.
 * @param body - Shell text containing exactly one safe simple command.
 * @returns Updated command-prefix rule.
 */
export async function updateCommandPermissionRule(
  ruleId: string,
  body: UpdateCommandPermissionRuleRequest,
): Promise<CommandPermissionRule> {
  const response = await request(`/api/command-permissions/${encodeURIComponent(ruleId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(updateCommandPermissionRuleRequestSchema.parse(body)),
  });
  return updateCommandPermissionRuleResponseSchema.parse(await response.json()).rule;
}

/**
 * Permanently removes one globally allowed command prefix.
 *
 * @param ruleId - Stable rule UUID.
 * @returns A promise that settles after Backend deletion succeeds.
 */
export async function deleteCommandPermissionRule(ruleId: string): Promise<void> {
  await request(`/api/command-permissions/${encodeURIComponent(ruleId)}`, {
    method: "DELETE",
  });
}
