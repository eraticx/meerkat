/** MCP connectivity and tool adaptation for the agent runtime. */
export { connectMcpSession, connectMcpTools, McpTool } from "./client.js";
export { createMcpTransport } from "./transport.js";
export {
  McpAuthRequiredError,
  McpHttpError,
  type AuthProvider,
  type McpFetch,
} from "@earendil-works/pi-mcp";
export * from "./oauth.js";
export type {
  McpConnectionConfiguration,
  McpToolDiscoveryPage,
  McpToolSession,
  McpToolSessionOptions,
} from "./types.js";
