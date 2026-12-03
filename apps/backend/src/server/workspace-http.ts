import type { IncomingMessage } from "node:http";

import {
  projectWorkspaceQuerySchema,
  commitProjectChangesRequestSchema,
  commitProjectChangesResponseSchema,
  generateCommitMessageRequestSchema,
  generateCommitMessageResponseSchema,
  getProjectContextResponseSchema,
  getProjectChangesResponseSchema,
  getProjectFileDiffQuerySchema,
  getProjectFileDiffResponseSchema,
  getProjectFilePreviewQuerySchema,
  getProjectFilePreviewResponseSchema,
  imageMediaTypeSchema,
  listProjectsResponseSchema,
  attachmentSchema,
  attachmentContentQuerySchema,
  archiveProjectRequestSchema,
  archiveProjectResponseSchema,
  projectSchema,
  pinProjectRequestSchema,
  pinProjectResponseSchema,
  pushProjectChangesRequestSchema,
  pushProjectChangesResponseSchema,
  reorderProjectsRequestSchema,
  searchProjectFilesQuerySchema,
  searchProjectFilesResponseSchema,
  updateProjectRequestSchema,
  updateProjectResponseSchema,
  uploadAttachmentResponseSchema,
} from "@meerkat/protocol";

import { AttachmentNotFoundError, type AttachmentService } from "../attachment/service.js";
import { ApiServiceError } from "./errors.js";
import type { ModelProviderService } from "../model/configure.js";
import type { SessionService } from "../session/service.js";
import {
  ProjectFileNotFoundError,
  ProjectFileNotPreviewableError,
} from "../project/file-preview.js";
import {
  ProjectGitOperationError,
  type ProjectGitFailureReason,
} from "../project/git-operations.js";
import { ProjectChangeNotFoundError, ProjectDiffTooLargeError } from "../project/git-review.js";
import {
  InvalidProjectPathError,
  ProjectInUseError,
  ProjectNotFoundError,
  ProjectOrderConflictError,
  ProjectPathConflictError,
  type ProjectService,
} from "../project/service.js";
import { readBinaryBody } from "./read-binary-body.js";
import { handleProjectCreateRequest } from "./project-create-http.js";
import { handleProjectDirectoryRequest } from "./project-directory-http.js";
import { handleWorktreeRequest } from "./worktree-http.js";
import { readJsonBody } from "./read-json-body.js";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type WorkspaceHttpResult =
  | { status: 200 | 201 | 202; body: unknown }
  | { status: 200; content: Buffer; mediaType: string; fileName: string }
  | { status: 204 };

/**
 * Handles local project and image attachment resources.
 *
 * @param projects - Registered project coordinator.
 * @param sessions - Session coordinator guarding directory edits against active tool execution.
 * @param attachments - Uploaded image coordinator.
 * @param modelProviders - Configured model provider coordinator.
 * @param request - Incoming loopback HTTP request.
 * @param url - Parsed request URL.
 * @returns A structured response, or null when the route belongs elsewhere.
 */
export async function handleWorkspaceRequest(
  projects: ProjectService,
  sessions: SessionService,
  attachments: AttachmentService,
  modelProviders: ModelProviderService,
  request: IncomingMessage,
  url: URL,
): Promise<WorkspaceHttpResult | null> {
  const worktreeResult = await handleWorktreeRequest(projects, request, url);
  if (worktreeResult) return worktreeResult;
  const createResult = await handleProjectCreateRequest(projects, request, url);
  if (createResult) return createResult;
  const selectedWorkspace = projectWorkspaceQuerySchema.safeParse(
    url.pathname.startsWith("/api/projects/") && url.searchParams.has("worktreePath")
      ? { worktreePath: url.searchParams.get("worktreePath") }
      : {},
  );
  if (!selectedWorkspace.success)
    throw new ApiServiceError("INVALID_REQUEST", "工作位置查询格式无效。");
  const { worktreePath } = selectedWorkspace.data;
  const directoryResult = await handleProjectDirectoryRequest(projects, request, url, worktreePath);
  if (directoryResult) return directoryResult;
  if (request.method === "GET" && url.pathname === "/api/projects") {
    return {
      status: 200,
      body: listProjectsResponseSchema.parse({ projects: projects.listProjects() }),
    };
  }

  if (request.method === "PATCH" && url.pathname === "/api/projects/order") {
    const parsed = reorderProjectsRequestSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      throw new ApiServiceError("INVALID_REQUEST", "项目排序格式无效。");
    }
    try {
      await projects.reorderProjects(parsed.data.projectIds);
      return { status: 204 };
    } catch (error) {
      if (error instanceof ProjectOrderConflictError) {
        throw new ApiServiceError("INVALID_REQUEST", "项目列表已变化，请刷新后重试排序。");
      }
      throw error;
    }
  }

  const navigationRoute = /^\/api\/projects\/([^/]+)\/(archive|pin)$/.exec(url.pathname);
  if (request.method === "PATCH" && navigationRoute) {
    const projectId = decodeURIComponent(navigationRoute[1] ?? "");
    if (!projectSchema.shape.id.safeParse(projectId).success) {
      throw new ApiServiceError("INVALID_REQUEST", "项目 ID 格式无效。");
    }
    const pinning = navigationRoute[2] === "pin";
    const requestSchema = pinning ? pinProjectRequestSchema : archiveProjectRequestSchema;
    const parsed = requestSchema.safeParse(await readJsonBody(request));
    if (!parsed.success)
      throw new ApiServiceError(
        "INVALID_REQUEST",
        pinning ? "置顶状态格式无效。" : "归档状态格式无效。",
      );
    try {
      const project =
        "pinned" in parsed.data
          ? await projects.setPinned(projectId, parsed.data.pinned)
          : await projects.setArchived(projectId, parsed.data.archived);
      return {
        status: 200,
        body: (pinning ? pinProjectResponseSchema : archiveProjectResponseSchema).parse({
          project,
        }),
      };
    } catch (error) {
      if (error instanceof ProjectNotFoundError) {
        throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
      }
      throw error;
    }
  }

  const projectRoute = /^\/api\/projects\/([^/]+)$/.exec(url.pathname);
  if (projectRoute && (request.method === "PATCH" || request.method === "DELETE")) {
    const projectId = decodeURIComponent(projectRoute[1] ?? "");
    if (!projectSchema.shape.id.safeParse(projectId).success) {
      throw new ApiServiceError("INVALID_REQUEST", "项目 ID 格式无效。");
    }
    try {
      if (request.method === "PATCH") {
        const parsed = updateProjectRequestSchema.safeParse(await readJsonBody(request));
        if (!parsed.success) {
          throw new ApiServiceError("INVALID_REQUEST", "项目名称或目录格式无效。");
        }
        const { rootPath, additionalRootPaths } = parsed.data;
        const changesDirectories = rootPath !== undefined || additionalRootPaths !== undefined;
        const update = () => projects.updateProject(projectId, parsed.data);
        const project = changesDirectories
          ? await sessions.changeProjectWorkspace(
              projectId,
              update,
              projects.isAdditiveRelink(projectId, rootPath, additionalRootPaths),
            )
          : await update();
        return { status: 200, body: updateProjectResponseSchema.parse({ project }) };
      }
      projects.getProject(projectId);
      await sessions.deleteProjectSessions(projectId);
      await projects.deleteProject(projectId);
      return { status: 204 };
    } catch (error) {
      if (error instanceof ProjectNotFoundError) {
        throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
      }
      if (error instanceof InvalidProjectPathError) {
        throw new ApiServiceError("INVALID_REQUEST", "项目目录不存在或不是文件夹。");
      }
      if (error instanceof ProjectPathConflictError) {
        throw new ApiServiceError("INVALID_REQUEST", "该目录已登记为其他项目。");
      }
      if (error instanceof ProjectInUseError) {
        throw new ApiServiceError("INVALID_REQUEST", "删除项目时有新会话写入，请重试。");
      }
      throw error;
    }
  }

  const projectContextRoute = /^\/api\/projects\/([^/]+)\/context$/.exec(url.pathname);
  if (request.method === "GET" && projectContextRoute) {
    const projectId = decodeURIComponent(projectContextRoute[1] ?? "");
    if (!projectSchema.shape.id.safeParse(projectId).success) {
      throw new ApiServiceError("INVALID_REQUEST", "项目 ID 格式无效。");
    }
    try {
      return {
        status: 200,
        body: getProjectContextResponseSchema.parse({
          context: await projects.getProjectContext(projectId, worktreePath),
        }),
      };
    } catch (error) {
      if (error instanceof ProjectNotFoundError) {
        throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
      }
      throw error;
    }
  }

  const projectFileDiffRoute = /^\/api\/projects\/([^/]+)\/changes\/diff$/.exec(url.pathname);
  if (request.method === "GET" && projectFileDiffRoute) {
    const projectId = decodeURIComponent(projectFileDiffRoute[1] ?? "");
    const parsedQuery = getProjectFileDiffQuerySchema.safeParse({
      path: url.searchParams.get("path") ?? "",
    });
    if (!projectSchema.shape.id.safeParse(projectId).success || !parsedQuery.success) {
      throw new ApiServiceError("INVALID_REQUEST", "项目差异查询格式无效。");
    }
    try {
      return {
        status: 200,
        body: getProjectFileDiffResponseSchema.parse({
          diff: await projects.getProjectFileDiff(projectId, parsedQuery.data.path, worktreePath),
        }),
      };
    } catch (error) {
      if (error instanceof ProjectNotFoundError) {
        throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
      }
      if (error instanceof InvalidProjectPathError) {
        throw new ApiServiceError("INVALID_REQUEST", "项目目录不可用，请先重新关联目录。");
      }
      if (error instanceof ProjectChangeNotFoundError) {
        throw new ApiServiceError("INVALID_REQUEST", "文件已不在当前修改列表中，请刷新后重试。");
      }
      if (error instanceof ProjectDiffTooLargeError) {
        throw new ApiServiceError("INVALID_REQUEST", "文件差异超过 8 MiB，无法在审阅栏中显示。");
      }
      throw error;
    }
  }

  const projectChangesRoute = /^\/api\/projects\/([^/]+)\/changes$/.exec(url.pathname);
  if (request.method === "GET" && projectChangesRoute) {
    const projectId = decodeURIComponent(projectChangesRoute[1] ?? "");
    if (!projectSchema.shape.id.safeParse(projectId).success) {
      throw new ApiServiceError("INVALID_REQUEST", "项目 ID 格式无效。");
    }
    try {
      return {
        status: 200,
        body: getProjectChangesResponseSchema.parse({
          changes: await projects.getProjectChanges(projectId, worktreePath),
        }),
      };
    } catch (error) {
      if (error instanceof ProjectNotFoundError) {
        throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
      }
      if (error instanceof InvalidProjectPathError) {
        throw new ApiServiceError("INVALID_REQUEST", "项目目录不可用，请先重新关联目录。");
      }
      throw error;
    }
  }

  const projectGenerateCommitMessageRoute =
    /^\/api\/projects\/([^/]+)\/git\/generate-commit-message$/.exec(url.pathname);
  if (request.method === "POST" && projectGenerateCommitMessageRoute) {
    const projectId = decodeURIComponent(projectGenerateCommitMessageRoute[1] ?? "");
    const parsed = generateCommitMessageRequestSchema.safeParse(await readJsonBody(request));
    if (!projectSchema.shape.id.safeParse(projectId).success || !parsed.success) {
      throw new ApiServiceError("INVALID_REQUEST", "生成提交信息请求格式无效。");
    }
    const model = modelProviders.resolveQuickTaskModel();
    if (!model) {
      throw new ApiServiceError("MODEL_REQUEST_FAILED", "未配置可用的模型，请先在设置中添加模型。");
    }
    const controller = new AbortController();
    request.once("close", () => controller.abort());
    try {
      return {
        status: 200,
        body: generateCommitMessageResponseSchema.parse(
          await projects.generateCommitMessage(
            projectId,
            parsed.data,
            model,
            controller.signal,
            worktreePath,
          ),
        ),
      };
    } catch (error) {
      mapProjectMutationError(error);
    }
  }

  const projectCommitRoute = /^\/api\/projects\/([^/]+)\/git\/commit$/.exec(url.pathname);
  if (request.method === "POST" && projectCommitRoute) {
    const projectId = decodeURIComponent(projectCommitRoute[1] ?? "");
    const parsed = commitProjectChangesRequestSchema.safeParse(await readJsonBody(request));
    if (!projectSchema.shape.id.safeParse(projectId).success || !parsed.success) {
      throw new ApiServiceError("INVALID_REQUEST", "Git 提交请求格式无效。");
    }
    try {
      return {
        status: 200,
        body: commitProjectChangesResponseSchema.parse(
          await projects.commitProjectChanges(projectId, parsed.data, worktreePath),
        ),
      };
    } catch (error) {
      mapProjectMutationError(error);
    }
  }

  const projectPushRoute = /^\/api\/projects\/([^/]+)\/git\/push$/.exec(url.pathname);
  if (request.method === "POST" && projectPushRoute) {
    const projectId = decodeURIComponent(projectPushRoute[1] ?? "");
    const parsed = pushProjectChangesRequestSchema.safeParse(await readJsonBody(request));
    if (!projectSchema.shape.id.safeParse(projectId).success || !parsed.success) {
      throw new ApiServiceError("INVALID_REQUEST", "Git 推送请求格式无效。");
    }
    try {
      return {
        status: 200,
        body: pushProjectChangesResponseSchema.parse(
          await projects.pushProjectChanges(projectId, parsed.data, worktreePath),
        ),
      };
    } catch (error) {
      mapProjectMutationError(error);
    }
  }

  const projectFilesRoute = /^\/api\/projects\/([^/]+)\/files$/.exec(url.pathname);
  if (request.method === "GET" && projectFilesRoute) {
    const projectId = decodeURIComponent(projectFilesRoute[1] ?? "");
    const parsedQuery = searchProjectFilesQuerySchema.safeParse({
      query: url.searchParams.get("query") ?? "",
    });
    if (!projectSchema.shape.id.safeParse(projectId).success || !parsedQuery.success) {
      throw new ApiServiceError("INVALID_REQUEST", "项目文件查询格式无效。");
    }
    try {
      return {
        status: 200,
        body: searchProjectFilesResponseSchema.parse({
          files: await projects.searchProjectFiles(projectId, parsedQuery.data.query, worktreePath),
        }),
      };
    } catch (error) {
      if (error instanceof ProjectNotFoundError) {
        throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
      }
      if (error instanceof InvalidProjectPathError) {
        throw new ApiServiceError("INVALID_REQUEST", "项目目录不可用，请先重新关联目录。");
      }
      throw error;
    }
  }

  const projectFilePreviewRoute = /^\/api\/projects\/([^/]+)\/files\/preview$/.exec(url.pathname);
  if (request.method === "GET" && projectFilePreviewRoute) {
    const projectId = decodeURIComponent(projectFilePreviewRoute[1] ?? "");
    const parsedQuery = getProjectFilePreviewQuerySchema.safeParse({
      path: url.searchParams.get("path") ?? "",
    });
    if (!projectSchema.shape.id.safeParse(projectId).success || !parsedQuery.success) {
      throw new ApiServiceError("INVALID_REQUEST", "项目文件预览查询格式无效。");
    }
    try {
      return {
        status: 200,
        body: getProjectFilePreviewResponseSchema.parse({
          file: await projects.getProjectFilePreview(
            projectId,
            parsedQuery.data.path,
            worktreePath,
          ),
        }),
      };
    } catch (error) {
      if (error instanceof ProjectNotFoundError) {
        throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
      }
      if (error instanceof InvalidProjectPathError) {
        throw new ApiServiceError("INVALID_REQUEST", "项目目录不可用，请先重新关联目录。");
      }
      if (error instanceof ProjectFileNotFoundError) {
        throw new ApiServiceError("PROJECT_FILE_NOT_FOUND", "文件不存在或不是可预览的普通文件。");
      }
      if (error instanceof ProjectFileNotPreviewableError) {
        throw new ApiServiceError("INVALID_REQUEST", "二进制文件或超过 2 MiB 的文件无法预览。");
      }
      throw error;
    }
  }

  if (request.method === "POST" && url.pathname === "/api/attachments") {
    const mediaType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
    const parsedMediaType = imageMediaTypeSchema.safeParse(mediaType);
    const fileName = url.searchParams.get("fileName")?.trim();
    if (!parsedMediaType.success || !fileName || fileName.length > 255) {
      throw new ApiServiceError("INVALID_REQUEST", "图片类型或文件名无效。");
    }
    const data = await readBinaryBody(request, MAX_IMAGE_BYTES);
    if (!matchesImageSignature(parsedMediaType.data, data)) {
      throw new ApiServiceError("INVALID_REQUEST", "图片内容与声明类型不匹配。");
    }
    const attachment = await attachments.createAttachment(fileName, parsedMediaType.data, data);
    return {
      status: 201,
      body: uploadAttachmentResponseSchema.parse({ attachment }),
    };
  }

  const attachmentRoute = /^\/api\/attachments\/([^/]+)(\/content)?$/.exec(url.pathname);
  if (!attachmentRoute) {
    return null;
  }
  const attachmentId = attachmentRoute[1] ?? "";
  if (!attachmentSchema.shape.id.safeParse(attachmentId).success) {
    throw new ApiServiceError("INVALID_REQUEST", "图片 ID 格式无效。");
  }

  try {
    if (request.method === "GET" && attachmentRoute[2] === "/content") {
      const query = attachmentContentQuerySchema.safeParse({
        sessionId: url.searchParams.get("sessionId") ?? undefined,
      });
      if (!query.success) throw new ApiServiceError("INVALID_REQUEST", "会话 ID 格式无效。");
      const { sessionId } = query.data;
      const attachment =
        sessionId === undefined
          ? await attachments.loadAttachment(attachmentId)
          : await attachments.loadInputAttachment(attachmentId, sessionId);
      return {
        status: 200,
        content: attachment.data,
        mediaType: attachment.mediaType,
        fileName: attachment.fileName,
      };
    }
    if (request.method === "DELETE" && attachmentRoute[2] === undefined) {
      await attachments.deletePendingAttachment(attachmentId);
      return { status: 204 };
    }
  } catch (error) {
    if (error instanceof AttachmentNotFoundError) {
      throw new ApiServiceError(
        "ATTACHMENT_NOT_FOUND",
        "图片不存在、不属于该会话或已离开上传暂存区。",
      );
    }
    throw error;
  }
  return null;
}

function mapProjectMutationError(error: unknown): never {
  if (error instanceof ProjectNotFoundError) {
    throw new ApiServiceError("PROJECT_NOT_FOUND", "项目不存在或已被删除。");
  }
  if (error instanceof InvalidProjectPathError) {
    throw new ApiServiceError("INVALID_REQUEST", "项目目录不可用，请先重新关联目录。");
  }
  if (error instanceof ProjectGitOperationError) {
    throw new ApiServiceError("INVALID_REQUEST", projectGitFailureMessage(error.reason));
  }
  throw error;
}

function projectGitFailureMessage(reason: ProjectGitFailureReason): string {
  switch (reason) {
    case "not-repository":
      return "当前项目未启用 Git。";
    case "root-mismatch":
      return "提交和推送仅支持登记为项目的 Git 仓库根目录。";
    case "conflicts":
      return "存在未解决的冲突，请处理后重试。";
    case "nothing-to-commit":
      return "没有可提交的修改。";
    case "detached-head":
      return "当前没有可推送的本地分支。";
    case "remote-not-found":
      return "选择的 Git 远端不存在，请刷新后重试。";
    case "upstream-not-configured":
      return "当前分支尚未配置上游，请选择远端后推送。";
    case "commit-failed":
      return "提交失败，请检查 Git 用户信息或提交钩子后重试。";
    case "index-sync-failed":
      return "提交已创建，但暂存区状态刷新失败，请在终端检查 Git 状态。";
    case "push-failed":
      return "推送失败，请检查网络、Git 凭证及远端分支状态。";
  }
}

function matchesImageSignature(
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif",
  data: Buffer,
): boolean {
  switch (mediaType) {
    case "image/gif":
      return ["GIF87a", "GIF89a"].includes(data.subarray(0, 6).toString("ascii"));
    case "image/png":
      return data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case "image/jpeg":
      return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    case "image/webp":
      return (
        data.subarray(0, 4).toString("ascii") === "RIFF" &&
        data.subarray(8, 12).toString("ascii") === "WEBP"
      );
  }
}
