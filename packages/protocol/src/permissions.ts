import { z } from "zod";

import { compactUuidSchema } from "./uuid.js";

/** Session-scoped guarded auto-approval and full-access presets. */
export const permissionModeSchema = z.enum(["auto-approve", "full-access"]);

export type PermissionMode = z.infer<typeof permissionModeSchema>;

/** Argument-token prefix used to authorize one family of simple shell commands. */
export const commandPrefixPatternSchema = z
  .object({
    command: z.string().min(1).max(8_192),
    tokens: z.array(z.string().max(8_192)).min(1).max(256),
  })
  .strict();

export type CommandPrefixPattern = z.infer<typeof commandPrefixPatternSchema>;

/** One globally persisted command-prefix permission. */
export const commandPermissionRuleSchema = commandPrefixPatternSchema
  .extend({
    id: compactUuidSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export type CommandPermissionRule = z.infer<typeof commandPermissionRuleSchema>;

/** Response body containing every globally allowed command prefix. */
export const listCommandPermissionRulesResponseSchema = z
  .object({ rules: z.array(commandPermissionRuleSchema) })
  .strict();

const commandPermissionRuleCommandSchema = z
  .object({ command: z.string().trim().min(1).max(8_192) })
  .strict();

/** Request body for manually adding one command-prefix rule. */
export const createCommandPermissionRuleRequestSchema = commandPermissionRuleCommandSchema;

export type CreateCommandPermissionRuleRequest = z.infer<
  typeof createCommandPermissionRuleRequestSchema
>;

/** Response body returned after one command-prefix rule is added. */
export const createCommandPermissionRuleResponseSchema = z
  .object({ rule: commandPermissionRuleSchema })
  .strict();

/** Request body for replacing one command-prefix rule. */
export const updateCommandPermissionRuleRequestSchema = commandPermissionRuleCommandSchema;

export type UpdateCommandPermissionRuleRequest = z.infer<
  typeof updateCommandPermissionRuleRequestSchema
>;

/** Response body returned after one command-prefix rule changes. */
export const updateCommandPermissionRuleResponseSchema = z
  .object({ rule: commandPermissionRuleSchema })
  .strict();
