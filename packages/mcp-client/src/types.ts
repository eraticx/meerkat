import type { AuthProvider, McpFetch } from "@earendil-works/pi-mcp";
import type { AgentToolSet } from "@meerkat/tool-execution";

/** Transport-neutral MCP server snapshot accepted by the client package. */
export type McpConnectionConfiguration =
  | {
      transport: "stdio";
      command: string;
      args: readonly string[];
      env: Readonly<Record<string, string>>;
    }
  | {
      transport: "streamable-http";
      url: string;
      headers: Readonly<Record<string, string>>;
    };

/** Optional model-visible naming policy for one MCP session. */
export interface McpToolSessionOptions {
  /** Stable server identity used to prevent tool-name collisions across MCP sessions. */
  readonly toolNamespace?: string;
  /** Backend-owned bearer provider for a Streamable HTTP connection. */
  readonly authProvider?: AuthProvider;
  /** Optional HTTP fetch policy, e.g. to prevent redirects on managed authorization. */
  readonly fetch?: McpFetch;
}

/** One complete tool catalog; Pi's client handles and validates upstream pagination. */
export interface McpToolDiscoveryPage {
  /** Newly discovered tools from this page only. */
  readonly tools: AgentToolSet;
  /** Opaque continuation cursor, or null after the final page. */
  readonly nextCursor: string | null;
}

/** Caller-scoped MCP tools and the connection that owns discovery and execution. */
export interface McpToolSession {
  /** All tools discovered so far, preserving stable model-visible names across pages. */
  readonly tools: AgentToolSet;
  /** Discovers the complete catalog once through Pi; subsequent calls return an empty final page. */
  discoverNext(signal?: AbortSignal): Promise<McpToolDiscoveryPage>;
  /** Closes the underlying transport after any active discovery finishes. */
  close(): Promise<void>;
}
