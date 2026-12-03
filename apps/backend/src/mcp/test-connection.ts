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
 * @returns The positive number of tools exposed by the server.
 * @throws {McpServerNotFoundError} When the configured server no longer exists.
 * @throws {McpServerConnectionError} When connection fails or no tools are available.
 */
export async function testMcpServerConnection(
  service: McpServerService,
  serverId: string,
  signal?: AbortSignal,
): Promise<number> {
  let session: Awaited<ReturnType<McpServerService["acquireTools"]>> | null = null;
  try {
    session = await service.acquireTools(serverId, signal, true);
    const toolCount = Object.keys(session.tools).length;
    if (toolCount === 0) {
      throw new McpServerConnectionError("该 MCP 服务没有提供可用工具。");
    }
    return toolCount;
  } catch (error) {
    if (error instanceof McpServerNotFoundError) throw error;
    if (error instanceof McpServerConnectionError) throw error;
    throw new McpServerConnectionError(describeMcpConnectionError(error));
  } finally {
    await session?.close().catch(() => undefined);
  }
}
