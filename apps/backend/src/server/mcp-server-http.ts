import type { IncomingMessage } from "node:http";

import {
  createMcpServerRequestSchema,
  getMcpServerResponseSchema,
  listMcpServersResponseSchema,
  mcpOAuthAttemptIdSchema,
  mcpOAuthAttemptStatusSchema,
  mcpOAuthStartRequestSchema,
  mcpOAuthStartResponseSchema,
  mcpServerIdSchema,
  mcpServerResponseSchema,
  testMcpServerResponseSchema,
  updateMcpServerRequestSchema,
} from "@meerkat/protocol";

import { ApiServiceError } from "./errors.js";
import {
  DuplicateMcpServerNameError,
  McpServerNotFoundError,
  type McpServerService,
} from "../mcp/configure.js";
import { McpOAuthOperationError } from "../mcp/oauth-error.js";
import { McpServerConnectionError, testMcpServerConnection } from "../mcp/test-connection.js";
import { readJsonBody } from "./read-json-body.js";

type McpServerHttpResult =
  { readonly status: 200 | 201; readonly body: unknown } | { readonly status: 204 };

/**
 * Handles persisted MCP server configuration resources.
 *
 * @param service - MCP server configuration coordinator.
 * @param request - Incoming loopback HTTP request.
 * @param url - Parsed request URL.
 * @returns A validated JSON response, or null when the route belongs elsewhere.
 */
export async function handleMcpServerRequest(
  service: McpServerService,
  request: IncomingMessage,
  url: URL,
): Promise<McpServerHttpResult | null> {
  if (url.pathname === "/api/mcp-servers") {
    if (request.method === "GET") {
      return {
        status: 200,
        body: listMcpServersResponseSchema.parse({ servers: service.listServers() }),
      };
    }
    if (request.method === "POST") {
      const parsedRequest = createMcpServerRequestSchema.safeParse(await readJsonBody(request));
      if (!parsedRequest.success) {
        throw new ApiServiceError("INVALID_REQUEST", "MCP 服务配置格式无效。");
      }
      try {
        const server = await service.createServer(parsedRequest.data);
        return { status: 201, body: mcpServerResponseSchema.parse({ server }) };
      } catch (error) {
        throwMcpServerError(error);
      }
    }
  }

  const testRoute = /^\/api\/mcp-servers\/([^/]+)\/test$/.exec(url.pathname);
  if (request.method === "POST" && testRoute) {
    const serverId = requireServerId(testRoute[1] ?? "");
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.once("aborted", abort);
    try {
      const result = await testMcpServerConnection(service, serverId, controller.signal);
      return { status: 200, body: testMcpServerResponseSchema.parse(result) };
    } catch (error) {
      throwMcpServerError(error);
    } finally {
      request.off("aborted", abort);
    }
  }

  const oauth = await handleMcpOAuthRequest(service, request, url);
  if (oauth) return oauth;

  const serverRoute = /^\/api\/mcp-servers\/([^/]+)$/.exec(url.pathname);
  if (
    !serverRoute ||
    (request.method !== "GET" && request.method !== "PATCH" && request.method !== "DELETE")
  ) {
    return null;
  }

  const serverId = requireServerId(serverRoute[1] ?? "");

  if (request.method === "GET") {
    const server = service.getServer(serverId);
    if (!server) throwMcpServerNotFound();
    return { status: 200, body: getMcpServerResponseSchema.parse({ server }) };
  }

  try {
    if (request.method === "DELETE") {
      await service.deleteServer(serverId);
      return { status: 204 };
    }
    const parsedRequest = updateMcpServerRequestSchema.safeParse(await readJsonBody(request));
    if (!parsedRequest.success) {
      throw new ApiServiceError("INVALID_REQUEST", "MCP 服务配置格式无效。");
    }
    const server = await service.updateServer(serverId, parsedRequest.data);
    return { status: 200, body: mcpServerResponseSchema.parse({ server }) };
  } catch (error) {
    throwMcpServerError(error);
  }
}

async function handleMcpOAuthRequest(
  service: McpServerService,
  request: IncomingMessage,
  url: URL,
): Promise<McpServerHttpResult | null> {
  const route = /^\/api\/mcp-servers\/([^/]+)\/oauth(?:\/([^/]+))?$/.exec(url.pathname);
  if (!route) return null;
  const serverId = requireServerId(route[1] ?? "");
  const attemptId = route[2];
  const server = service.getServer(serverId);
  if (!server) throwMcpServerNotFound();
  try {
    if (!attemptId) {
      if (request.method === "POST") {
        const body = mcpOAuthStartRequestSchema.safeParse(await readJsonBody(request));
        if (!body.success) throw new ApiServiceError("INVALID_REQUEST", "OAuth 授权模式无效。");
        // Reading the body is asynchronous; do not start from a pre-edit declaration.
        const current = service.getServer(serverId);
        if (!current) throwMcpServerNotFound();
        const attempt = await service.oauth.start(current, body.data.mode);
        return { status: 201, body: mcpOAuthStartResponseSchema.parse(attempt) };
      }
      if (request.method === "DELETE") {
        await service.clearOAuth(serverId);
        return { status: 204 };
      }
      return null;
    }
    if (!mcpOAuthAttemptIdSchema.safeParse(attemptId).success) {
      throw new ApiServiceError("INVALID_REQUEST", "OAuth 授权尝试 ID 无效。");
    }
    if (request.method === "GET") {
      return {
        status: 200,
        body: mcpOAuthAttemptStatusSchema.parse(service.oauth.getAttempt(serverId, attemptId)),
      };
    }
    if (request.method === "DELETE") {
      service.oauth.cancel(serverId, attemptId);
      return { status: 204 };
    }
    return null;
  } catch (error) {
    throwMcpServerError(error);
  }
}

function requireServerId(serverId: string): string {
  if (!mcpServerIdSchema.safeParse(serverId).success) {
    throw new ApiServiceError("INVALID_REQUEST", "MCP 服务 ID 格式无效。");
  }
  return serverId;
}

function throwMcpServerError(error: unknown): never {
  if (error instanceof McpServerNotFoundError) throwMcpServerNotFound();
  if (error instanceof McpOAuthOperationError) {
    const codes = {
      "not-found": "MCP_OAUTH_ATTEMPT_NOT_FOUND",
      conflict: "MCP_OAUTH_CONFLICT",
      "storage-unavailable": "MCP_OAUTH_STORAGE_UNAVAILABLE",
    } as const;
    throw new ApiServiceError(codes[error.kind], error.message);
  }
  if (error instanceof McpServerConnectionError) {
    throw new ApiServiceError("MCP_CONNECTION_FAILED", error.message);
  }
  if (error instanceof DuplicateMcpServerNameError) {
    throw new ApiServiceError("INVALID_REQUEST", "MCP 服务名称不能重复。");
  }
  throw error;
}

function throwMcpServerNotFound(): never {
  throw new ApiServiceError("MCP_SERVER_NOT_FOUND", "MCP 服务不存在或已被删除。");
}
