import type { TestMcpServerResponse } from "@meerkat/protocol";

import { McpServerNotFoundError, type McpServerService } from "./configure.js";
import { describeMcpConnectionError } from "./connection-error.js";

/** Signals a public-safe failure while connecting to or discovering tools from an MCP server. */
export class McpServerConnectionError extends Error {}

/**
 * Connects through the shared on-demand manager and verifies the discovered tool catalog.
 *
 * @param service - Persisted MCP server configuration owner.
 * @param serverId - Stable configured server ID to check, enabled or disabled.
 * @param signal - Optional cancellation signal for connection and discovery.
 * @returns The positive tool count or a verified OAuth requirement.
 * @throws {McpServerNotFoundError} When the configured server no longer exists.
 * @throws {McpServerConnectionError} When connection fails or no tools are available.
 */
export async function testMcpServerConnection(
  service: McpServerService,
  serverId: string,
  signal?: AbortSignal,
): Promise<TestMcpServerResponse> {
  const server = service.getServer(serverId);
  if (!server) throw new McpServerNotFoundError();
  const generation = service.oauth.generation(serverId);
  let session: Awaited<ReturnType<McpServerService["acquireTools"]>> | null = null;
  try {
    session = await service.acquireTools(serverId, signal, true);
    const toolCount = Object.keys(session.tools).length;
    if (toolCount === 0) {
      throw new McpServerConnectionError("该 MCP 服务没有提供可用工具。");
    }
    if (service.oauth.generation(serverId) !== generation) {
      throw new McpServerConnectionError("MCP 配置或授权状态已变化，请重新测试。");
    }
    service.oauth.diagnosticSucceeded(server);
    return { toolCount };
  } catch (error) {
    if (error instanceof McpServerNotFoundError) throw error;
    if (error instanceof McpServerConnectionError) throw error;
    const oauth = await service.oauth.finalDiagnostic(server, generation, error, signal);
    if (oauth) return { oauth };
    throw new McpServerConnectionError(describeMcpConnectionError(error));
  } finally {
    await session?.close().catch(() => undefined);
  }
}
