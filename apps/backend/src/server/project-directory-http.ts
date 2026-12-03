import type { IncomingMessage } from "node:http";
import {
  listProjectDirectoryQuerySchema,
  listProjectDirectoryResponseSchema,
  projectSchema,
} from "@meerkat/protocol";

import { ProjectDirectoryNotReadableError } from "../project/directory-browser.js";
import {
  InvalidProjectPathError,
  ProjectNotFoundError,
  type ProjectService,
} from "../project/service.js";
import { ApiServiceError } from "./errors.js";

/**
 * Handles bounded read-only directory resources, returning null for unrelated routes.
 * @param projects - Approved project-root resolver and directory service.
 * @param request - Incoming local request; only GET is handled.
 * @param url - Parsed URL with path and pagination query parameters.
 * @param worktreePath - Optional working-tree selection already validated by the workspace handler.
 * @returns A validated directory response; invalid, unavailable or unsafe selections become public-safe API errors.
 */
export async function handleProjectDirectoryRequest(
  projects: ProjectService,
  request: IncomingMessage,
  url: URL,
  worktreePath?: string,
): Promise<{ status: 200; body: unknown } | null> {
  const route = /^\/api\/projects\/([^/]+)\/directories$/.exec(url.pathname);
  if (request.method !== "GET" || !route) return null;
  const projectId = decodeURIComponent(route[1] ?? "");
  const parsedQuery = listProjectDirectoryQuerySchema.safeParse({
    path: url.searchParams.get("path") ?? "",
    offset: url.searchParams.get("offset") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!projectSchema.shape.id.safeParse(projectId).success || !parsedQuery.success) {
    throw new ApiServiceError("INVALID_REQUEST", "项目目录查询格式无效。");
  }
  try {
    return {
      status: 200,
      body: listProjectDirectoryResponseSchema.parse({
        directory: await projects.listProjectDirectory(projectId, parsedQuery.data, worktreePath),
      }),
    };
  } catch (error) {
    if (error instanceof ProjectNotFoundError)
      throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
    if (error instanceof InvalidProjectPathError)
      throw new ApiServiceError("INVALID_REQUEST", "项目目录不可用，请先重新关联目录。");
    if (error instanceof ProjectDirectoryNotReadableError)
      throw new ApiServiceError("INVALID_REQUEST", "目录不存在、不可读取或不在允许的项目目录内。");
    throw error;
  }
}
