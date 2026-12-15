const CODEMODE_MCP_GLOBAL_TOKENS = [
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
  "searchtools",
  "all_tools",
];
const CODEMODE_IDENTIFIER_PATTERN = /[A-Za-z0-9_$-]+/g;

/** Minimal enabled MCP server identity required to match codemode script references. */
export interface CodemodeMcpServerCandidate {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
}

/**
 * Resolves enabled MCP servers a codemode script may reference so unapproved servers can prompt
 * and register before execution.
 *
 * @param input - Raw `codemode` tool input object containing optional `code` source.
 * @param servers - Configured MCP server summaries for the current backend.
 * @param requestedServers - Explicit `/mcp:<name>` server filter for the active prompt, if any.
 * @returns `null` when no MCP server appears needed, `undefined` when any enabled server may be
 * searched, or the matched server IDs.
 */
export function resolveCodemodeMcpTargets(
  input: unknown,
  servers: readonly CodemodeMcpServerCandidate[],
  requestedServers: readonly string[] | undefined,
): readonly string[] | undefined | null {
  const code =
    typeof input === "object" &&
    input !== null &&
    "code" in input &&
    typeof (input as { code?: unknown }).code === "string"
      ? (input as { code: string }).code
      : "";
  if (!code) return null;
  const enabled = servers.filter((server) => server.enabled);
  if (enabled.length === 0) return null;

  const lower = code.toLowerCase();
  const tokens = code.match(CODEMODE_IDENTIFIER_PATTERN) ?? [];
  const comparableTokens = tokens.map(comparableName).filter(Boolean);
  const matched = enabled
    .filter((server) => matchesCodemodeServer(server, lower, comparableTokens))
    .map((server) => server.id);
  if (matched.length > 0) return matched;

  if (
    CODEMODE_MCP_GLOBAL_TOKENS.some((token) => lower.includes(token)) ||
    /\b(?:api|describeNamespace|describeTool)\s*\(/.test(code)
  ) {
    return requestedServers;
  }
  return null;
}

function matchesCodemodeServer(
  server: CodemodeMcpServerCandidate,
  lowerCode: string,
  comparableTokens: readonly string[],
): boolean {
  const idLower = server.id.toLowerCase();
  const nameLower = server.name.trim().toLowerCase();
  if (lowerCode.includes(`mcp__${idLower}`) || lowerCode.includes(idLower)) return true;
  if (nameLower.length > 0 && lowerCode.includes(nameLower)) return true;

  const idKey = comparableName(server.id);
  const namespaceKey = comparableName(`mcp__${server.id}`);
  const nameKey = comparableName(server.name);
  return comparableTokens.some(
    (token) =>
      (namespaceKey.length > 0 && token.includes(namespaceKey)) ||
      (idKey.length > 0 && token === idKey) ||
      (nameKey.length > 0 && (token === nameKey || token.includes(`mcp${nameKey}`))),
  );
}

/** Normalizes names without case or punctuation, matching Pi codemode member resolution. */
function comparableName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}
