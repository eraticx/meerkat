import { homedir } from "node:os";
import { resolve } from "node:path";

import {
  StdioTransport,
  StreamableHttpTransport,
  type AuthProvider,
  type McpFetch,
  type McpTransport,
} from "@earendil-works/pi-mcp";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";

import type { McpConnectionConfiguration } from "./types.js";

/**
 * Creates Pi's transport while preserving Meerkat's literal credentials and safe stdio environment.
 * @param configuration - Validated server values; credentials are not expanded as shell commands.
 * @param cwd - Session workspace used by stdio servers; defaults to the Backend working directory.
 * @param authProvider - Optional bearer provider for HTTP servers.
 * @param fetch - Optional HTTP request policy, not used by stdio.
 * @returns An unopened Pi transport; its owner must start and close it.
 */
export function createMcpTransport(
  configuration: McpConnectionConfiguration,
  cwd = process.cwd(),
  authProvider?: AuthProvider,
  fetch?: McpFetch,
): McpTransport {
  if (configuration.transport === "streamable-http") {
    return new StreamableHttpTransport({
      url: configuration.url,
      headers: { ...configuration.headers },
      ...(authProvider ? { authProvider } : {}),
      ...(fetch ? { fetch } : {}),
    });
  }
  return new StdioTransport({
    command: expandHome(configuration.command),
    args: configuration.args.map(expandHome),
    cwd: resolve(expandHome(cwd)),
    env: { ...getDefaultEnvironment(), ...configuration.env },
    inheritEnv: false,
    stderr: "pipe",
  });
}

function expandHome(value: string): string {
  if (value === "~") return homedir();
  return value.startsWith("~/") || value.startsWith("~\\")
    ? resolve(homedir(), value.slice(2))
    : value;
}
