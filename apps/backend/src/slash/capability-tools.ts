import { createRegisteredTool, textToolResult, type AgentToolSet } from "@meerkat/tool-execution";

import type { McpServerService } from "../mcp/configure.js";
import type { SkillDescriptor, SkillService } from "../skill/service.js";

const DEFAULT_SKILL_PAGE_CHARACTERS = 6_000;
const MAX_SKILL_PAGE_CHARACTERS = 12_000;

/** App capability metadata and progressive Skill readers; Pi owns MCP discovery and connections. */
export interface PreparedCapabilityTools {
  tools: AgentToolSet;
  /** Effective metadata snapshot shared with Pi and the progressive read tools. */
  skillDescriptors: readonly SkillDescriptor[];
}

/**
 * Creates the app catalog and Skill reader without opening any MCP connection.
 * @param mcpServers - Configured service metadata exposed to the model.
 * @param skills - Effective global and project Skill resolver.
 * @param projectRoot - Canonical project root, or null for global-only Skill discovery.
 * @returns Tools and Skill metadata; MCP tools are discovered through Pi's tool_search.
 */
export async function createCapabilityTools(
  mcpServers: McpServerService,
  skills: SkillService,
  projectRoot: string | null,
): Promise<PreparedCapabilityTools> {
  const skillDescriptors = await skills.listSkills(projectRoot);
  const modelInvocableSkills = skillDescriptors.filter(
    (descriptor) => !descriptor.disableModelInvocation,
  );
  const tools: AgentToolSet = {
    list_capabilities: createRegisteredTool({
      name: "list_capabilities",
      description:
        "列出当前工作区可按需使用的 Skill 和 MCP 服务。仅在用户任务可能需要扩展能力时调用；普通编码任务不要调用。MCP 工具通过 tool_search 搜索并加载。",
      inputSchema: objectSchema({}, []),
      permission: { kind: "read" },
      execute: () => {
        const details = {
          skills: modelInvocableSkills.map(({ name, description, source }) => ({
            name,
            description,
            source,
          })),
          mcpServers: mcpServers
            .listServers()
            .filter(({ enabled }) => enabled)
            .map(({ id, name, transport }) => ({ id, name, transport })),
        };
        return textToolResult(
          [
            "Skills:",
            ...(details.skills.length
              ? details.skills.map(
                  (skill) => `- ${skill.name} (${skill.source}): ${skill.description}`,
                )
              : ["- 无"]),
            "MCP 服务（使用 tool_search 搜索并加载工具）：",
            ...(details.mcpServers.length
              ? details.mcpServers.map((server) => `- ${server.name} (${server.id})`)
              : ["- 无"]),
          ].join("\n"),
          details,
        );
      },
    }),
    read_skill: createRegisteredTool({
      name: "read_skill",
      description:
        "分页读取可用 Skill 的完整说明和引用基准目录。仅加载与当前任务直接相关的 Skill，并按 nextOffset 继续读取剩余内容。",
      inputSchema: objectSchema(
        {
          name: { type: "string", minLength: 1, description: "Skill 名称。" },
          offset: { type: "integer", minimum: 0, description: "字符偏移，默认为 0。" },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: MAX_SKILL_PAGE_CHARACTERS,
            description: `本页最大字符数，默认为 ${String(DEFAULT_SKILL_PAGE_CHARACTERS)}。`,
          },
          fingerprint: {
            type: "string",
            minLength: 64,
            maxLength: 64,
            description: "读取续页时必须回传上一页返回的内容指纹。",
          },
        },
        ["name"],
      ),
      permission: { kind: "read" },
      execute: async (input) => {
        const name = requiredString(input, "name");
        const offset = optionalInteger(input, "offset", 0, Number.MAX_SAFE_INTEGER) ?? 0;
        const limit =
          optionalInteger(input, "limit", 1, MAX_SKILL_PAGE_CHARACTERS) ??
          DEFAULT_SKILL_PAGE_CHARACTERS;
        const expectedFingerprint = optionalString(input, "fingerprint");
        const descriptor = modelInvocableSkills.find((skill) => skill.name === name);
        if (!descriptor) throw new Error("指定的 Skill 不存在、已失效或仅允许用户显式调用。");
        const skill = await skills.loadSkill(descriptor);
        if (offset > 0) {
          if (!expectedFingerprint)
            throw new Error("读取 Skill 续页必须提供上一页返回的内容指纹。");
          if (expectedFingerprint !== skill.fingerprint) {
            throw new Error("Skill 内容已变化，请从 offset 0 重新读取。");
          }
        }
        const content = skill.content.slice(offset, offset + limit);
        const nextOffset = offset + content.length;
        const details = {
          name: skill.name,
          description: skill.description,
          source: skill.source,
          path: skill.path,
          baseDir: skill.baseDir,
          fingerprint: skill.fingerprint,
          offset,
          content,
          nextOffset: nextOffset < skill.content.length ? nextOffset : null,
          totalCharacters: skill.content.length,
        };
        return textToolResult(
          [
            `Skill: ${skill.name}`,
            `引用目录：${skill.baseDir}`,
            `内容指纹：${skill.fingerprint}`,
            `当前位置：${String(offset)}`,
            `下一页位置：${details.nextOffset === null ? "无" : String(details.nextOffset)}`,
            "",
            content,
          ].join("\n"),
          details,
        );
      },
    }),
  };
  return { tools, skillDescriptors };
}

function requiredString(input: unknown, key: string): string {
  const value = readRecord(input)[key];
  if (typeof value !== "string" || value.trim().length === 0)
    throw new Error(`${key} 必须是非空字符串。`);
  return value.trim();
}

function optionalInteger(
  input: unknown,
  key: string,
  minimum: number,
  maximum: number,
): number | undefined {
  const value = readRecord(input)[key];
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new Error(`${key} 必须是 ${String(minimum)} 到 ${String(maximum)} 之间的整数。`);
  }
  return value as number;
}

function optionalString(input: unknown, key: string): string | undefined {
  const value = readRecord(input)[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error(`${key} 必须是 SHA-256 内容指纹。`);
  }
  return value;
}

function readRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("工具参数必须是对象。");
  return input as Record<string, unknown>;
}

function objectSchema(
  properties: Record<string, Record<string, unknown>>,
  required: readonly string[],
): Record<string, unknown> {
  return { type: "object", properties, required, additionalProperties: false };
}
