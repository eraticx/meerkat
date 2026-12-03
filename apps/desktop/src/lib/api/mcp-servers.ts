import {
  createMcpServerRequestSchema,
  getMcpServerResponseSchema,
  listMcpServersResponseSchema,
  mcpServerResponseSchema,
  testMcpServerResponseSchema,
  updateMcpServerRequestSchema,
  type CreateMcpServerRequest,
  type McpServer,
  type McpServerDetail,
  type UpdateMcpServerRequest,
} from "@meerkat/protocol";

import { request } from "@meerkat/local-client";

/**
 * Loads configured MCP servers without exposing stored environment values.
 *
 * @param signal - Optional cancellation signal for view disposal.
 * @returns Servers in persisted insertion order.
 */
export async function listMcpServers(signal?: AbortSignal): Promise<McpServer[]> {
  const response = await request("/api/mcp-servers", signal ? { signal } : undefined);
  return listMcpServersResponseSchema.parse(await response.json()).servers;
}

/**
 * Loads one MCP server including environment values for explicit editing.
 *
 * @param serverId - Stable configured server ID.
 * @returns Complete server configuration.
 */
export async function getMcpServer(serverId: string): Promise<McpServerDetail> {
  const response = await request(`/api/mcp-servers/${encodeURIComponent(serverId)}`, {
    cache: "no-store",
  });
  return getMcpServerResponseSchema.parse(await response.json()).server;
}

/**
 * Adds and persists one local STDIO MCP server.
 *
 * @param body - Validated command, arguments, environment and enabled state.
 * @returns Created non-sensitive server metadata.
 */
export async function createMcpServer(body: CreateMcpServerRequest): Promise<McpServer> {
  const response = await request("/api/mcp-servers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(createMcpServerRequestSchema.parse(body)),
  });
  return mcpServerResponseSchema.parse(await response.json()).server;
}

/**
 * Replaces one local STDIO MCP server declaration.
 *
 * @param serverId - Stable configured server ID.
 * @param body - Complete replacement configuration.
 * @returns Updated non-sensitive server metadata.
 */
export async function updateMcpServer(
  serverId: string,
  body: UpdateMcpServerRequest,
): Promise<McpServer> {
  const response = await request(`/api/mcp-servers/${encodeURIComponent(serverId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(updateMcpServerRequestSchema.parse(body)),
  });
  return mcpServerResponseSchema.parse(await response.json()).server;
}

/**
 * Permanently deletes one configured MCP server.
 *
 * @param serverId - Stable configured server ID.
 * @returns A promise that resolves after the Backend confirms deletion.
 */
export async function deleteMcpServer(serverId: string): Promise<void> {
  await request(`/api/mcp-servers/${encodeURIComponent(serverId)}`, { method: "DELETE" });
}

/**
 * Opens and immediately closes one configured MCP server after discovering its tools.
 *
 * @param serverId - Stable configured server ID, enabled or disabled.
 * @param signal - Optional cancellation signal for leaving the settings view.
 * @returns The positive number of tools discovered during the shared on-demand connection.
 */
export async function testMcpServer(serverId: string, signal?: AbortSignal): Promise<number> {
  const response = await request(`/api/mcp-servers/${encodeURIComponent(serverId)}/test`, {
    method: "POST",
    ...(signal ? { signal } : {}),
  });
  return testMcpServerResponseSchema.parse(await response.json()).toolCount;
}
