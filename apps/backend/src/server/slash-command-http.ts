import type { IncomingMessage } from "node:http";

import { listSlashCommandsQuerySchema, listSlashCommandsResponseSchema } from "@meerkat/protocol";

import { ApiServiceError } from "./errors.js";
import {
  InvalidProjectPathError,
  ProjectNotFoundError,
  type ProjectService,
} from "../project/service.js";
import { SlashCommandError, type SlashCommandService } from "../slash/service.js";

/**
 * Returns the slash catalog for the ordinary workspace or one registered project.
 *
 * @param slashCommands - Catalog and invocation coordinator.
 * @param projects - Registered project coordinator used to resolve project-local Skills.
 * @param request - Incoming loopback HTTP request.
 * @param url - Parsed request URL.
 * @returns A validated catalog response, or null for unrelated routes.
 */
export async function handleSlashCommandRequest(
  slashCommands: SlashCommandService,
  projects: ProjectService,
  request: IncomingMessage,
  url: URL,
): Promise<{ status: 200; body: unknown } | null> {
  if (request.method !== "GET" || url.pathname !== "/api/slash-commands") return null;
  const parsed = listSlashCommandsQuerySchema.safeParse({
    ...(url.searchParams.has("projectId") ? { projectId: url.searchParams.get("projectId") } : {}),
    ...(url.searchParams.has("worktreePath")
      ? { worktreePath: url.searchParams.get("worktreePath") }
      : {}),
  });
  if (!parsed.success) {
    throw new ApiServiceError("INVALID_REQUEST", "斜杠指令项目范围格式无效。");
  }

  if (parsed.data.worktreePath && !parsed.data.projectId)
    throw new ApiServiceError("INVALID_REQUEST", "工作树必须关联项目。");
  try {
    const projectRoot = parsed.data.projectId
      ? await projects.resolveProjectRoot(parsed.data.projectId, parsed.data.worktreePath)
      : null;
    return {
      status: 200,
      body: listSlashCommandsResponseSchema.parse({
        commands: await slashCommands.listCommands(projectRoot),
      }),
    };
  } catch (error) {
    if (error instanceof ProjectNotFoundError) {
      throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
    }
    if (error instanceof InvalidProjectPathError) {
      throw new ApiServiceError("INVALID_REQUEST", "项目目录不可用，请先重新关联目录。");
    }
    if (error instanceof SlashCommandError) {
      throw new ApiServiceError(error.code, error.message);
    }
    throw error;
  }
}
