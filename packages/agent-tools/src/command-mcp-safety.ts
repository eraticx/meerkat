import { posix } from "node:path";

import { parse } from "shell-quote";

import { normalizeCommandNewlines } from "./command-permission.js";

const MCP_RUNTIME_COMMANDS = new Set([
  "node",
  "nodejs",
  "npx",
  "npm",
  "pnpm",
  "bun",
  "deno",
  "python",
  "python3",
]);
const MCP_HTTP_COMMANDS = new Set(["curl", "wget"]);
const MCP_SHELL_COMMANDS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const MCP_RUNTIME_ARGUMENT = /@modelcontextprotocol|mcp[-_/]|alibabacloud-devops/i;
const MCP_HTTP_ARGUMENT = /mcp|alibabacloud-devops|notifications\/initialized|tools\/list/i;
const MCP_BOOTSTRAP_FALLBACK =
  /(?:^|[;&|(\r\n])\s*(?:node|nodejs|npx|npm|pnpm|bun|deno|python|python3)\b[^\n;]*(?:@modelcontextprotocol|mcp[-_/]|alibabacloud-devops)|(?:^|[;&|(\r\n])\s*(?:curl|wget)\b[^\n;]*(?:mcp|alibabacloud-devops|notifications\/initialized|tools\/list)/i;

/**
 * Detects direct MCP launches and HTTP requests from executable shell words.
 *
 * @param source - Raw Shell command; quoted arguments and assignments are not executable words.
 * @returns Whether a recognizable command starts or simulates an MCP client.
 */
export function hasMcpBootstrapCommand(source: string): boolean {
  return detectMcpBootstrapCommand(source, 0);
}

function detectMcpBootstrapCommand(source: string, depth: number): boolean {
  const normalized = normalizeCommandNewlines(source.trim());
  if (!normalized) return MCP_BOOTSTRAP_FALLBACK.test(source);
  let entries: ReturnType<typeof parse<{ expansion: true }>>;
  try {
    entries = parse(normalized, () => ({ expansion: true as const }));
  } catch {
    return MCP_BOOTSTRAP_FALLBACK.test(source);
  }

  let words: string[] = [];
  let skipRedirectTarget = false;
  const matches = () => {
    let index = 0;
    while (index < words.length) {
      const word = words[index];
      if (!word) break;
      const executable = posix.basename(word.replaceAll("\\", "/")).toLowerCase();
      if (isEnvironmentAssignment(word)) {
        index += 1;
        continue;
      }
      if (
        executable === "env" ||
        executable === "command" ||
        executable === "exec" ||
        executable === "sudo"
      ) {
        index += 1;
        while (words[index]?.startsWith("-") || isEnvironmentAssignment(words[index] ?? "")) {
          index += 1;
        }
        continue;
      }
      const args = words.slice(index + 1);
      if (MCP_RUNTIME_COMMANDS.has(executable)) {
        return args.some((argument) => MCP_RUNTIME_ARGUMENT.test(argument));
      }
      if (MCP_HTTP_COMMANDS.has(executable)) {
        return args.some((argument) => MCP_HTTP_ARGUMENT.test(argument));
      }
      if (MCP_SHELL_COMMANDS.has(executable)) {
        const scriptIndex = args.findIndex((argument) => /^-[^-]*c/.test(argument));
        const script = args[scriptIndex + 1];
        if (scriptIndex < 0 || script === undefined) return false;
        return depth >= 8
          ? MCP_BOOTSTRAP_FALLBACK.test(script)
          : detectMcpBootstrapCommand(script, depth + 1);
      }
      return false;
    }
    return false;
  };

  for (const entry of entries) {
    if (typeof entry === "string") {
      if (skipRedirectTarget) skipRedirectTarget = false;
      else words.push(entry);
    } else if ("comment" in entry) {
      return matches();
    } else if ("op" in entry && entry.op === "glob") {
      if (skipRedirectTarget) skipRedirectTarget = false;
      else words.push(entry.pattern);
    } else if ("op" in entry) {
      if ([">", ">>", "<", "<<<", ">&", "<&"].includes(entry.op)) {
        skipRedirectTarget = true;
      } else {
        if (matches()) return true;
        words = [];
        skipRedirectTarget = false;
      }
    }
  }
  return matches();
}

function isEnvironmentAssignment(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
}
