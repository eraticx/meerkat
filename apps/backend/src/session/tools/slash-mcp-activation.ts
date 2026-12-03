import { agentAllowsToolCapability } from "../../agent/tool-policy.js";
import { SlashCommandError } from "../../slash/service.js";
import type { SessionHostOptions } from "../host/host-types.js";

/**
 * Validates an explicit MCP selection before Pi handles the prompt; the native extension connects it.
 * @param text - User prompt that may start with /mcp:<display name>.
 * @param services - App configuration and Agent policy; no connection is opened here.
 * @param agentId - Active Agent whose extension-execution capability is required.
 * @throws {SlashCommandError} When the server is unavailable or the Agent denies MCP execution.
 */
export function validateSlashMcp(
  text: string,
  services: Pick<SessionHostOptions, "agents" | "slashCommands">,
  agentId: string,
): void {
  const serverId = services.slashCommands.resolveMcpServerId(text);
  if (!serverId) return;
  if (
    !agentAllowsToolCapability(services.agents.getAgent(agentId).toolPolicy, "extension.execute")
  ) {
    throw new SlashCommandError("INVALID_REQUEST", "当前智能体未启用 MCP 扩展执行能力。");
  }
}
