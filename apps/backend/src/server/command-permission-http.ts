import type { IncomingMessage } from "node:http";

import {
  commandPermissionRuleSchema,
  createCommandPermissionRuleRequestSchema,
  createCommandPermissionRuleResponseSchema,
  listCommandPermissionRulesResponseSchema,
  updateCommandPermissionRuleRequestSchema,
  updateCommandPermissionRuleResponseSchema,
} from "@meerkat/protocol";

import { ApiServiceError } from "./errors.js";
import {
  CommandPermissionRuleNotFoundError,
  DuplicateCommandPermissionRuleError,
  InvalidCommandPermissionRuleError,
  type CommandPermissionService,
} from "../permission/command-service.js";
import { readJsonBody } from "./read-json-body.js";

type CommandPermissionHttpResult =
  { readonly status: 200; readonly body: unknown } | { readonly status: 204 };

/**
 * Handles global command-prefix permission resources.
 *
 * @param service - Persisted command permission coordinator.
 * @param request - Incoming loopback HTTP request.
 * @param url - Parsed request URL.
 * @returns A validated JSON response, or null when the route belongs elsewhere.
 */
export async function handleCommandPermissionRequest(
  service: CommandPermissionService,
  request: IncomingMessage,
  url: URL,
): Promise<CommandPermissionHttpResult | null> {
  if (request.method === "POST" && url.pathname === "/api/command-permissions") {
    try {
      const parsed = createCommandPermissionRuleRequestSchema.safeParse(
        await readJsonBody(request),
      );
      if (!parsed.success) {
        throw new ApiServiceError("INVALID_REQUEST", "命令权限格式无效。");
      }
      return {
        status: 200,
        body: createCommandPermissionRuleResponseSchema.parse({
          rule: await service.createRule(parsed.data.command),
        }),
      };
    } catch (error) {
      if (error instanceof DuplicateCommandPermissionRuleError) {
        throw new ApiServiceError("INVALID_REQUEST", "相同的命令前缀已经存在。");
      }
      if (error instanceof InvalidCommandPermissionRuleError) {
        throw new ApiServiceError("INVALID_REQUEST", "只能保存一条不含复杂 Shell 语法的命令前缀。");
      }
      throw error;
    }
  }

  if (request.method === "GET" && url.pathname === "/api/command-permissions") {
    return {
      status: 200,
      body: listCommandPermissionRulesResponseSchema.parse({ rules: service.listRules() }),
    };
  }

  const ruleRoute = /^\/api\/command-permissions\/([^/]+)$/.exec(url.pathname);
  if (!ruleRoute || (request.method !== "PATCH" && request.method !== "DELETE")) return null;
  const ruleId = ruleRoute[1] ?? "";
  if (!commandPermissionRuleSchema.shape.id.safeParse(ruleId).success) {
    throw new ApiServiceError("INVALID_REQUEST", "命令权限 ID 格式无效。");
  }

  try {
    if (request.method === "DELETE") {
      await service.deleteRule(ruleId);
      return { status: 204 };
    }
    const parsed = updateCommandPermissionRuleRequestSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      throw new ApiServiceError("INVALID_REQUEST", "命令权限格式无效。");
    }
    return {
      status: 200,
      body: updateCommandPermissionRuleResponseSchema.parse({
        rule: await service.updateRule(ruleId, parsed.data.command),
      }),
    };
  } catch (error) {
    if (error instanceof CommandPermissionRuleNotFoundError) {
      throw new ApiServiceError("PERMISSION_RULE_NOT_FOUND", "命令权限不存在或已被删除。");
    }
    if (error instanceof DuplicateCommandPermissionRuleError) {
      throw new ApiServiceError("INVALID_REQUEST", "相同的命令前缀已经存在。");
    }
    if (error instanceof InvalidCommandPermissionRuleError) {
      throw new ApiServiceError("INVALID_REQUEST", "只能保存一条不含复杂 Shell 语法的命令前缀。");
    }
    throw error;
  }
}
