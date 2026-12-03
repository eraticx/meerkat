import { z } from "zod";

import { compactUuidSchema } from "./uuid.js";

/** Stable Agent capabilities mapped to concrete model-facing tools by the Backend. */
export const agentToolCapabilities = [
  "filesystem.read",
  "filesystem.ls",
  "filesystem.find",
  "filesystem.grep",
  "filesystem.modify",
  "command.execute",
  "environment.inspect",
  "web.fetch",
  "web.search",
  "task.write",
  "extension.discover",
  "extension.execute",
] as const;

/** Capabilities that are always available and are not configurable per Agent. */
export const agentToolCapabilitiesAlwaysAvailable = [
  "environment.inspect",
] as const satisfies readonly AgentToolCapability[];

export const agentToolCapabilitySchema = z.enum(agentToolCapabilities);
export type AgentToolCapability = z.infer<typeof agentToolCapabilitySchema>;

/** Agent-owned visibility policy applied before tools are sent to the model. */
export const agentToolPolicySchema = z
  .discriminatedUnion("mode", [
    z.object({ mode: z.literal("all") }).strict(),
    z
      .object({
        mode: z.literal("custom"),
        allowed: z.array(agentToolCapabilitySchema).max(agentToolCapabilities.length),
      })
      .strict(),
  ])
  .superRefine((policy, context) => {
    if (policy.mode === "custom" && new Set(policy.allowed).size !== policy.allowed.length) {
      context.addIssue({ code: "custom", message: "工具能力不能重复。", path: ["allowed"] });
    }
  });

export type AgentToolPolicy = z.infer<typeof agentToolPolicySchema>;

/** Persisted Agent configuration available to new Sessions. */
export const agentSchema = z
  .object({
    id: compactUuidSchema,
    name: z.string().trim().min(1).max(50),
    description: z.string().trim().max(500),
    prompt: z.string().trim().max(100_000),
    toolPolicy: agentToolPolicySchema,
    isDefault: z.boolean(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();

export type Agent = z.infer<typeof agentSchema>;

/** Editable values shared by Agent creation and updates. */
export const agentInputSchema = z
  .object({
    name: z.string().trim().min(1).max(50),
    description: z.string().trim().max(500),
    prompt: z.string().trim().max(100_000),
    toolPolicy: agentToolPolicySchema,
  })
  .strict();

export const createAgentRequestSchema = agentInputSchema;
export type CreateAgentRequest = z.infer<typeof createAgentRequestSchema>;

export const updateAgentRequestSchema = agentInputSchema;
export type UpdateAgentRequest = z.infer<typeof updateAgentRequestSchema>;

export const listAgentsResponseSchema = z.object({ agents: z.array(agentSchema) }).strict();
export type ListAgentsResponse = z.infer<typeof listAgentsResponseSchema>;

export const agentResponseSchema = z.object({ agent: agentSchema }).strict();
export type AgentResponse = z.infer<typeof agentResponseSchema>;
