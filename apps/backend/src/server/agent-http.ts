import type { IncomingMessage } from "node:http";

import {
  agentResponseSchema,
  agentSchema,
  createAgentRequestSchema,
  listAgentsResponseSchema,
  updateAgentRequestSchema,
} from "@meerkat/protocol";

import {
  AgentNotFoundError,
  DefaultAgentNotFoundError,
  DefaultAgentDeletionError,
  DuplicateAgentNameError,
  type AgentService,
} from "../agent/service.js";
import { ApiServiceError } from "./errors.js";
import { readJsonBody } from "./read-json-body.js";

type AgentHttpResult =
  { readonly status: 200 | 201; readonly body: unknown } | { readonly status: 204 };

/**
 * Handles Agent configuration CRUD routes.
 *
 * @param service - Durable Agent coordinator.
 * @param request - Incoming loopback request.
 * @param url - Parsed request URL.
 * @returns A validated response, or null for unrelated routes.
 */
export async function handleAgentRequest(
  service: AgentService,
  request: IncomingMessage,
  url: URL,
): Promise<AgentHttpResult | null> {
  if (url.pathname === "/api/agents") {
    if (request.method === "GET") {
      return {
        status: 200,
        body: listAgentsResponseSchema.parse({ agents: service.listAgents() }),
      };
    }
    if (request.method === "POST") {
      const parsed = createAgentRequestSchema.safeParse(await readJsonBody(request));
      if (!parsed.success) throwInvalidAgent();
      try {
        return {
          status: 201,
          body: agentResponseSchema.parse({ agent: await service.createAgent(parsed.data) }),
        };
      } catch (error) {
        throwAgentMutationError(error);
      }
    }
  }

  const route = /^\/api\/agents\/([^/]+)$/.exec(url.pathname);
  if (!route || (request.method !== "PATCH" && request.method !== "DELETE")) return null;
  const agentId = decodeURIComponent(route[1] ?? "");
  if (!agentSchema.shape.id.safeParse(agentId).success) throwInvalidAgent();

  try {
    if (request.method === "DELETE") {
      await service.deleteAgent(agentId);
      return { status: 204 };
    }
    const parsed = updateAgentRequestSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) throwInvalidAgent();
    return {
      status: 200,
      body: agentResponseSchema.parse({ agent: await service.updateAgent(agentId, parsed.data) }),
    };
  } catch (error) {
    throwAgentMutationError(error);
  }
}

function throwAgentMutationError(error: unknown): never {
  if (error instanceof AgentNotFoundError) {
    throw new ApiServiceError("INVALID_REQUEST", "智能体不存在或已被删除。");
  }
  if (error instanceof DefaultAgentDeletionError) {
    throw new ApiServiceError("INVALID_REQUEST", "默认智能体不能删除。");
  }
  if (error instanceof DefaultAgentNotFoundError) {
    throw new ApiServiceError("INTERNAL_ERROR", "默认智能体配置不存在，无法删除智能体。");
  }
  if (error instanceof DuplicateAgentNameError) {
    throw new ApiServiceError("INVALID_REQUEST", "智能体名称不能重复。");
  }
  throw error;
}

function throwInvalidAgent(): never {
  throw new ApiServiceError("INVALID_REQUEST", "智能体配置格式无效。");
}
