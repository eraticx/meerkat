import {
  agentInputSchema,
  agentResponseSchema,
  listAgentsResponseSchema,
  type Agent,
  type CreateAgentRequest,
  type UpdateAgentRequest,
} from "@meerkat/protocol";

import { request } from "@meerkat/local-client";

/** @returns All configured Agents, including the non-deletable default. */
export async function listAgents(signal?: AbortSignal): Promise<Agent[]> {
  const response = await request("/api/agents", signal ? { signal } : undefined);
  return listAgentsResponseSchema.parse(await response.json()).agents;
}

/** @param input - Display metadata, system instructions and model-visible tool policy. */
export async function createAgent(input: CreateAgentRequest): Promise<Agent> {
  const response = await request("/api/agents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(agentInputSchema.parse(input)),
  });
  return agentResponseSchema.parse(await response.json()).agent;
}

/**
 * @param agentId - Public Agent UUID.
 * @param input - Complete editable values.
 * @returns The updated Agent.
 */
export async function updateAgent(agentId: string, input: UpdateAgentRequest): Promise<Agent> {
  const response = await request(`/api/agents/${encodeURIComponent(agentId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(agentInputSchema.parse(input)),
  });
  return agentResponseSchema.parse(await response.json()).agent;
}

/** @param agentId - Public non-default Agent UUID to delete. */
export async function deleteAgent(agentId: string): Promise<void> {
  await request(`/api/agents/${encodeURIComponent(agentId)}`, { method: "DELETE" });
}
