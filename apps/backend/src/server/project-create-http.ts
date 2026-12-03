import type { IncomingMessage } from "node:http";

import {
  createProjectRequestSchema,
  createProjectResponseSchema,
  getProjectCreationOptionsResponseSchema,
} from "@meerkat/protocol";

import {
  InvalidProjectPathError,
  ProjectDirectoryExistsError,
  ProjectDirectoryPermissionError,
  ProjectPathConflictError,
  type ProjectService,
} from "../project/service.js";
import { ApiServiceError } from "./errors.js";
import { readJsonBody } from "./read-json-body.js";

/**
 * Handles create-project form defaults and project creation for both work types.
 *
 * @param projects - Registered project coordinator.
 * @param request - Incoming loopback HTTP request.
 * @param url - Parsed request URL.
 * @returns A structured response, or null when the route belongs elsewhere.
 * @throws {ApiServiceError} With a user-actionable message for invalid input or directory conflicts.
 */
export async function handleProjectCreateRequest(
  projects: ProjectService,
  request: IncomingMessage,
  url: URL,
): Promise<{ status: 200 | 201; body: unknown } | null> {
  if (request.method === "GET" && url.pathname === "/api/projects/creation-options") {
    return {
      status: 200,
      body: getProjectCreationOptionsResponseSchema.parse({
        options: projects.getCreationOptions(),
      }),
    };
  }
  if (request.method !== "POST" || url.pathname !== "/api/projects") return null;

  const parsed = createProjectRequestSchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    throw new ApiServiceError("INVALID_REQUEST", "项目信息格式无效，请检查名称、目录和画面配置。");
  }
  try {
    if (parsed.data.type === "video") {
      return {
        status: 201,
        body: createProjectResponseSchema.parse({
          project: await projects.createVideoProject(parsed.data),
        }),
      };
    }
    const result = await projects.registerProject(
      parsed.data.rootPath,
      parsed.data.additionalRootPaths,
      parsed.data.name,
    );
    return {
      status: result.created ? 201 : 200,
      body: createProjectResponseSchema.parse({ project: result.project }),
    };
  } catch (error) {
    if (error instanceof InvalidProjectPathError) {
      throw new ApiServiceError(
        "INVALID_REQUEST",
        parsed.data.type === "video"
          ? "存储位置不存在或不是文件夹。"
          : "项目目录不存在或不是文件夹。",
      );
    }
    if (error instanceof ProjectDirectoryExistsError) {
      throw new ApiServiceError(
        "INVALID_REQUEST",
        "项目目录已存在，请修改项目名称或选择其他存储位置。",
      );
    }
    if (error instanceof ProjectDirectoryPermissionError) {
      throw new ApiServiceError("INVALID_REQUEST", "没有权限在该存储位置创建项目目录。");
    }
    if (error instanceof ProjectPathConflictError) {
      throw new ApiServiceError("INVALID_REQUEST", "该目录已登记为其他项目。");
    }
    throw error;
  }
}
