import { ZodError } from "zod";
import type { IncomingMessage } from "node:http";
import {
  compactUuidSchema,
  createProjectWorktreeRequestSchema,
  createProjectWorktreeResponseSchema,
  listProjectWorktreesResponseSchema,
  previewWorktreeRemovalRequestSchema,
  previewWorktreeRemovalResponseSchema,
  removeProjectWorktreeRequestSchema,
} from "@meerkat/protocol";
import {
  InvalidProjectPathError,
  ProjectNotFoundError,
  type ProjectService,
} from "../project/service.js";
import { ApiServiceError } from "./errors.js";
import { readJsonBody } from "./read-json-body.js";

/** Routes explicit worktree management; schemas never accept force or arbitrary Git arguments. */
export async function handleWorktreeRequest(
  projects: ProjectService,
  request: IncomingMessage,
  url: URL,
) {
  const match = /^\/api\/projects\/([^/]+)\/worktrees(?:\/(removal-preview|remove))?$/.exec(
    url.pathname,
  );
  if (!match) return null;
  try {
    const projectId = compactUuidSchema.parse(decodeURIComponent(match[1] ?? ""));
    const project = projects.getProject(projectId);
    if (project.type === "video") {
      if (request.method === "GET" && !match[2]) {
        return {
          status: 200 as const,
          body: listProjectWorktreesResponseSchema.parse({
            supported: false,
            reason: "视频创作项目不支持 Git 工作树。",
            suggestedPath: project.rootPath,
            worktrees: [],
          }),
        };
      }
      throw new ApiServiceError("INVALID_REQUEST", "视频创作项目不支持 Git 工作树。");
    }
    if (request.method === "GET" && !match[2]) {
      return {
        status: 200 as const,
        body: listProjectWorktreesResponseSchema.parse(
          await projects.worktrees.list(projectId, project.rootPath),
        ),
      };
    }
    if (request.method !== "POST") return null;
    const root = await projects.resolveProjectRoot(projectId);
    const body = await readJsonBody(request);
    if (match[2] === "removal-preview") {
      const input = previewWorktreeRemovalRequestSchema.parse(body);
      return {
        status: 200 as const,
        body: previewWorktreeRemovalResponseSchema.parse({
          preview: await projects.worktrees.preview(root, input.path),
        }),
      };
    }
    if (match[2] === "remove") {
      await projects.worktrees.remove(root, removeProjectWorktreeRequestSchema.parse(body));
      return { status: 204 as const };
    }
    return {
      status: 201 as const,
      body: createProjectWorktreeResponseSchema.parse({
        worktree: await projects.worktrees.create(
          projectId,
          root,
          createProjectWorktreeRequestSchema.parse(body),
        ),
      }),
    };
  } catch (error) {
    if (error instanceof ProjectNotFoundError)
      throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
    if (error instanceof InvalidProjectPathError)
      throw new ApiServiceError("INVALID_REQUEST", "项目目录不可用，请重新关联目录。");
    if (error instanceof ApiServiceError) throw error;
    if (error instanceof ZodError || error instanceof URIError)
      throw new ApiServiceError(
        "INVALID_REQUEST",
        "工作树请求格式无效，请检查目录、分支和确认信息。",
      );
    throw new ApiServiceError(
      "INVALID_REQUEST",
      "无法执行工作树操作，请检查目录权限和 Git 状态后重试。",
    );
  }
}
