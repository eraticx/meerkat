import type { AgentToolSet } from "@meerkat/tool-execution";
import {
  agentToolCapabilitiesAlwaysAvailable,
  type AgentToolCapability,
  type AgentToolPolicy,
} from "@meerkat/protocol";

const TOOL_CAPABILITIES: Readonly<Record<string, AgentToolCapability>> = {
  read: "filesystem.read",
  read_plan: "filesystem.read",
  ls: "filesystem.ls",
  find: "filesystem.find",
  grep: "filesystem.grep",
  edit: "filesystem.modify",
  write: "filesystem.modify",
  write_plan: "filesystem.modify",
  bash: "command.execute",
  environment: "environment.inspect",
  webfetch: "web.fetch",
  websearch: "web.search",
  todowrite: "task.write",
  todoread: "task.write",
  list_capabilities: "extension.discover",
  read_skill: "extension.discover",
  tool_search: "extension.execute",
  list_mcp_resources: "extension.execute",
  list_mcp_resource_templates: "extension.execute",
  read_mcp_resource: "extension.execute",
};

/**
 * Checks whether one stable capability is visible to the selected Agent.
 *
 * @param policy - Persisted Agent visibility policy.
 * @param capability - Stable capability identifier independent of concrete tool names.
 * @returns Whether tools in this capability may be exposed to the model.
 */
export function agentAllowsToolCapability(
  policy: AgentToolPolicy,
  capability: AgentToolCapability,
): boolean {
  return (
    policy.mode === "all" ||
    agentToolCapabilitiesAlwaysAvailable.some((candidate) => candidate === capability) ||
    policy.allowed.includes(capability)
  );
}

/**
 * Restricts model-visible tools to the capabilities enabled for one Agent.
 *
 * Unknown tools are treated as extension execution so dynamically connected MCP tools remain
 * unavailable unless the Agent explicitly enables external execution.
 *
 * @param policy - Persisted Agent visibility policy.
 * @param tools - Concrete built-in and extension tools assembled for the selected model.
 * @returns The original set for all-tools Agents or a capability-filtered copy.
 */
export function toolsForAgent(policy: AgentToolPolicy, tools: AgentToolSet): AgentToolSet {
  if (policy.mode === "all") return tools;
  return Object.fromEntries(
    Object.entries(tools).filter(([name]) =>
      agentAllowsToolCapability(policy, TOOL_CAPABILITIES[name] ?? "extension.execute"),
    ),
  );
}
