import { agentSchema, commandPermissionRuleSchema } from "@meerkat/protocol";
import { z } from "zod";

import { DEFAULT_AGENT_ID } from "./identifiers.js";

/** 低频用户配置；项目登记由业务库单独保存。 */
export const controlConfigShape = {
  agents: z.array(agentSchema).min(1),
  commandPermissionRules: z.array(commandPermissionRuleSchema.omit({ command: true })),
};

export type ControlConfig = z.infer<z.ZodObject<typeof controlConfigShape>>;

/** 为新环境创建独立的默认配置集合。 */
export function createDefaultControlConfig(): ControlConfig {
  const now = new Date().toISOString();
  return {
    agents: [
      {
        id: DEFAULT_AGENT_ID,
        name: "默认智能体",
        description: "Meerkat 默认智能体",
        prompt: "",
        toolPolicy: { mode: "all" },
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    commandPermissionRules: [],
  };
}

/** 校验配置集合的身份唯一性和默认智能体；冲突写入校验上下文。 */
export function validateControlConfig(config: ControlConfig, context: z.RefinementCtx): void {
  if (config.agents.filter((agent) => agent.isDefault).length !== 1) {
    context.addIssue({
      code: "custom",
      path: ["agents"],
      message: "Exactly one default Agent is required",
    });
  }
  for (const [section, values] of [
    ["agents", config.agents.map((item) => item.id)],
    ["agents", config.agents.map((item) => item.name)],
    ["commandPermissionRules", config.commandPermissionRules.map((item) => item.id)],
    [
      "commandPermissionRules",
      config.commandPermissionRules.map((item) => JSON.stringify(item.tokens)),
    ],
  ] as const) {
    if (new Set(values).size !== values.length) {
      context.addIssue({
        code: "custom",
        path: [section],
        message: "Duplicate configuration entry",
      });
    }
  }
}
