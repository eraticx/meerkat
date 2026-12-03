import { randomUUID } from "node:crypto";

import { eq, notInArray } from "drizzle-orm";
import type { Agent, CreateAgentRequest, UpdateAgentRequest } from "@meerkat/protocol";

import type { MeerkatConfigStore } from "../storage/config-store.js";
import type { MeerkatDatabase } from "../storage/database.js";
import { sessionTable } from "../storage/schema.js";

export const DEFAULT_AGENT_NAME = "默认智能体";
export const DEFAULT_AGENT_DESCRIPTION = "Meerkat 默认智能体";
export class AgentNotFoundError extends Error {}
export class DefaultAgentNotFoundError extends Error {}
export class DefaultAgentDeletionError extends Error {}
export class DuplicateAgentNameError extends Error {}

/** Owns Agent configuration and repairs Session references after interrupted deletions. */
export class AgentService {
  private readonly deleting = new Set<string>();
  public constructor(
    private readonly config: MeerkatConfigStore,
    private readonly database: MeerkatDatabase,
  ) {}

  /** @returns Configured Agents with the default first and stable creation order. */
  public listAgents(): Agent[] {
    return this.config
      .get()
      .agents.toSorted(
        (a, b) =>
          Number(b.isDefault) - Number(a.isDefault) || a.createdAt.localeCompare(b.createdAt),
      );
  }

  /** @returns The schema-validated default Agent; also repairs stale database references. */
  public ensureDefaultAgent(): Agent {
    const agent = this.getDefaultAgent();
    this.database.orm
      .update(sessionTable)
      .set({ agentId: agent.id })
      .where(
        notInArray(
          sessionTable.agentId,
          this.config.get().agents.map(({ id }) => id),
        ),
      )
      .run();
    return agent;
  }

  /** @returns The unique configured default. @throws When configuration has no default. */
  public getDefaultAgent(): Agent {
    const agent = this.config.get().agents.find((candidate) => candidate.isDefault);
    if (!agent) throw new DefaultAgentNotFoundError();
    return agent;
  }

  /** @returns The Agent identified by `agentId`. @throws When it was removed. */
  public getAgent(agentId: string): Agent {
    const agent = this.config.get().agents.find(({ id }) => id === agentId);
    if (!agent || this.deleting.has(agentId)) throw new AgentNotFoundError();
    return agent;
  }

  /** Persists a custom Agent; uniqueness is checked inside the shared mutation queue. */
  public async createAgent(input: CreateAgentRequest): Promise<Agent> {
    const now = new Date().toISOString();
    const agent: Agent = {
      ...input,
      id: randomUUID().replaceAll("-", ""),
      isDefault: false,
      createdAt: now,
      updatedAt: now,
    };
    await this.config.update((current) => {
      requireUniqueName(current.agents, input.name);
      return { ...current, agents: [...current.agents, agent] };
    });
    return agent;
  }

  /** Replaces editable Agent fields while retaining identity and default status. */
  public async updateAgent(agentId: string, input: UpdateAgentRequest): Promise<Agent> {
    const saved = await this.config.update((current) => {
      if (this.deleting.has(agentId) || !current.agents.some(({ id }) => id === agentId))
        throw new AgentNotFoundError();
      requireUniqueName(current.agents, input.name, agentId);
      return {
        ...current,
        agents: current.agents.map((agent) =>
          agent.id === agentId
            ? { ...agent, ...input, updatedAt: new Date().toISOString() }
            : agent,
        ),
      };
    });
    const agent = saved.agents.find(({ id }) => id === agentId);
    if (!agent) throw new AgentNotFoundError();
    return agent;
  }

  /**
   * Removes a custom Agent, then reassigns Sessions to the default.
   * Config commits first: startup deterministically repairs a crash before the database update.
   */
  public async deleteAgent(agentId: string): Promise<void> {
    this.getAgent(agentId);
    this.deleting.add(agentId);
    try {
      const saved = await this.config.update((current) => {
        const agent = current.agents.find(({ id }) => id === agentId);
        if (!agent) throw new AgentNotFoundError();
        if (agent.isDefault) throw new DefaultAgentDeletionError();
        return { ...current, agents: current.agents.filter(({ id }) => id !== agentId) };
      });
      const defaultAgent = saved.agents.find((agent) => agent.isDefault);
      if (!defaultAgent) throw new DefaultAgentNotFoundError();
      this.database.orm
        .update(sessionTable)
        .set({ agentId: defaultAgent.id })
        .where(eq(sessionTable.agentId, agentId))
        .run();
    } finally {
      this.deleting.delete(agentId);
    }
  }
}

function requireUniqueName(agents: readonly Agent[], name: string, excludedId?: string): void {
  if (agents.some((agent) => agent.name === name && agent.id !== excludedId))
    throw new DuplicateAgentNameError();
}
