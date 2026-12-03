import type { ApiErrorCode, SlashCommandItem } from "@meerkat/protocol";

import type { McpServerService } from "../mcp/configure.js";
import type { InlineExtension, SessionManager } from "@earendil-works/pi-coding-agent";
import type { AgentPermissionContext, ToolExecutionService } from "@meerkat/tool-execution";
import { createPiMcpExtension } from "../mcp/pi-extension.js";
import type { SkillService } from "../skill/service.js";
import { createCapabilityTools, type PreparedCapabilityTools } from "./capability-tools.js";

const MAX_SLASH_DESCRIPTION_LENGTH = 1_000;

/** Public-safe slash catalog failure. */
export class SlashCommandError extends Error {
  public constructor(
    public readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SlashCommandError";
  }
}

/** Builds the composer command catalog and Session-scoped capability tools. */
export class SlashCommandService {
  public constructor(
    private readonly mcpServers: McpServerService,
    private readonly skills: SkillService,
  ) {}

  /** Returns internal commands, enabled MCP services and effective Skills. */
  public async listCommands(projectRoot: string | null): Promise<SlashCommandItem[]> {
    const skills = await this.skills.listSkills(projectRoot);
    return [
      {
        kind: "internal",
        id: "new",
        name: "new",
        invocation: "/new",
        description: "在当前工作区开始新会话",
      },
      {
        kind: "internal",
        id: "compact",
        name: "compact",
        invocation: "/compact",
        description: "压缩当前会话的历史上下文",
      },
      {
        kind: "internal",
        id: "plan",
        name: "plan",
        invocation: "/plan",
        description: "进入计划模式，生成、编辑会话 Markdown 计划并按计划实施",
      },
      ...this.mcpServers
        .listServers()
        .filter((server) => server.enabled)
        .map((server): SlashCommandItem => ({
          kind: "mcp",
          id: server.id,
          name: server.name,
          invocation: `/mcp:${server.name}`,
          description:
            server.transport === "stdio"
              ? "使用该 STDIO MCP 服务提供的工具"
              : "使用该 Streamable HTTP MCP 服务提供的工具",
          transport: server.transport,
        })),
      ...skills.map((skill): SlashCommandItem => ({
        kind: "skill",
        id: skill.name,
        name: skill.name,
        invocation: `/skill:${skill.name}`,
        description: truncateDescription(skill.description),
        source: skill.source,
      })),
    ];
  }

  /** Resolves a leading MCP slash invocation to its enabled server ID. */
  public resolveMcpServerId(content: string): string | null {
    const value = content.trimStart();
    if (!value.startsWith("/mcp:")) return null;
    const server = this.mcpServers
      .listServers()
      .filter(({ enabled }) => enabled)
      .sort((left, right) => right.name.length - left.name.length)
      .find(({ name }) => matchesInvocation(value, `/mcp:${name}`));
    if (!server) {
      throw new SlashCommandError("MCP_SERVER_NOT_FOUND", "输入的 MCP 服务不存在或未启用。");
    }
    return server.id;
  }

  /** Loads Pi MCP only for Agents allowed to execute extensions; configuration stays app-owned. */
  public createMcpExtensions(
    execution: ToolExecutionService,
    permission: AgentPermissionContext,
    agentDirectory: string,
    manager: SessionManager,
    allowed: boolean,
  ): InlineExtension[] {
    return allowed
      ? [
          createPiMcpExtension({
            service: this.mcpServers,
            execution,
            permission,
            agentDirectory,
            manager,
            resolveRequestedServer: (prompt) => this.resolveMcpServerId(prompt),
          }),
        ]
      : [];
  }

  /** Creates progressive Skill readers and the app capability catalog without MCP connections. */
  public createCapabilityTools(projectRoot: string | null): Promise<PreparedCapabilityTools> {
    return createCapabilityTools(this.mcpServers, this.skills, projectRoot);
  }
}

function matchesInvocation(content: string, invocation: string): boolean {
  return (
    content.startsWith(invocation) &&
    (content.length === invocation.length || /\s/.test(content[invocation.length] ?? ""))
  );
}

function truncateDescription(description: string): string {
  const normalized = description.replace(/\s+/gu, " ").trim();
  if (normalized.length <= MAX_SLASH_DESCRIPTION_LENGTH) return normalized;
  return `${normalized.slice(0, MAX_SLASH_DESCRIPTION_LENGTH - 1).trimEnd()}…`;
}
