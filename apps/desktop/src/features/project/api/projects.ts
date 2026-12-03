import {
  archiveProjectRequestSchema,
  archiveProjectResponseSchema,
  commitProjectChangesRequestSchema,
  commitProjectChangesResponseSchema,
  createProjectRequestSchema,
  createProjectResponseSchema,
  generateCommitMessageRequestSchema,
  generateCommitMessageResponseSchema,
  getProjectContextResponseSchema,
  getProjectCreationOptionsResponseSchema,
  getProjectChangesResponseSchema,
  getProjectFileDiffQuerySchema,
  getProjectFileDiffResponseSchema,
  getProjectFilePreviewQuerySchema,
  getProjectFilePreviewResponseSchema,
  listProjectsResponseSchema,
  listProjectDirectoryQuerySchema,
  listProjectDirectoryResponseSchema,
  pinProjectRequestSchema,
  pinProjectResponseSchema,
  pushProjectChangesRequestSchema,
  pushProjectChangesResponseSchema,
  reorderProjectsRequestSchema,
  searchProjectFilesQuerySchema,
  searchProjectFilesResponseSchema,
  updateProjectRequestSchema,
  updateProjectResponseSchema,
  type CommitProjectChangesResponse,
  type CreateProjectRequest,
  type ProjectCreationOptions,
  type ProjectDirectoryPage,
  type GenerateCommitMessageResponse,
  type Project,
  type ProjectChanges,
  type UpdateProjectRequest,
  type ProjectContext,
  type ProjectFile,
  type ProjectFileDiff,
  type ProjectFilePreview,
  type PushProjectChangesResponse,
} from "@meerkat/protocol";

import { workspaceUrl } from "./worktrees";
import { request } from "@meerkat/local-client";

/**
 * Loads local projects registered for workspace-scoped tools.
 *
 * @param signal - Optional cancellation signal for view disposal.
 * @returns Projects in user-defined order.
 */
export async function listProjects(signal?: AbortSignal): Promise<Project[]> {
  const response = await request("/api/projects", signal ? { signal } : undefined);
  return listProjectsResponseSchema.parse(await response.json()).projects;
}

/**
 * Replaces the complete persisted project order.
 *
 * @param projectIds - Every registered project UUID in the requested order.
 */
export async function reorderProjects(projectIds: readonly string[]): Promise<void> {
  const body = reorderProjectsRequestSchema.parse({ projectIds });
  await request("/api/projects/order", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Loads the current filesystem and Git context for one registered project.
 *
 * @param projectId - Public project UUID.
 * @param signal - Optional cancellation signal for view disposal or project changes.
 * @returns The canonical project path and current Git branch when available.
 */
export async function getProjectContext(
  projectId: string,
  signal?: AbortSignal,
  worktreePath?: string | null,
): Promise<ProjectContext> {
  const response = await request(
    workspaceUrl(`/api/projects/${encodeURIComponent(projectId)}/context`, worktreePath),
    signal ? { signal } : undefined,
  );
  return getProjectContextResponseSchema.parse(await response.json()).context;
}

/**
 * Loads all uncommitted changes for one registered project.
 *
 * @param projectId - Public project UUID whose working tree is inspected.
 * @param signal - Optional cancellation signal for view disposal or refresh.
 * @returns Repository state and changed file summaries relative to HEAD.
 */
export async function getProjectChanges(
  projectId: string,
  signal?: AbortSignal,
  worktreePath?: string | null,
): Promise<ProjectChanges> {
  const response = await request(
    workspaceUrl(`/api/projects/${encodeURIComponent(projectId)}/changes`, worktreePath),
    signal ? { signal } : undefined,
  );
  return getProjectChangesResponseSchema.parse(await response.json()).changes;
}

/**
 * Creates one local commit from the current registered project changes.
 *
 * @param projectId - Public project UUID whose repository is updated.
 * @param message - Commit description.
 * @param includeUnstaged - Whether working-tree and untracked changes are included.
 * @returns Created commit identity and refreshed repository status.
 */
export async function commitProjectChanges(
  projectId: string,
  message: string,
  includeUnstaged: boolean,
  worktreePath?: string | null,
): Promise<CommitProjectChangesResponse> {
  const body = commitProjectChangesRequestSchema.parse({ message, includeUnstaged });
  const response = await request(
    workspaceUrl(`/api/projects/${encodeURIComponent(projectId)}/git/commit`, worktreePath),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  return commitProjectChangesResponseSchema.parse(await response.json());
}

/**
 * Requests an AI-generated commit message for current project changes.
 *
 * @param projectId - Public project UUID whose changes are summarized.
 * @param includeUnstaged - Whether unstaged changes should be included.
 * @param signal - Optional cancellation signal.
 * @returns Generated commit message response.
 */
export async function generateCommitMessage(
  projectId: string,
  includeUnstaged: boolean,
  signal?: AbortSignal,
  worktreePath?: string | null,
): Promise<GenerateCommitMessageResponse> {
  const body = generateCommitMessageRequestSchema.parse({ includeUnstaged });
  const response = await request(
    workspaceUrl(
      `/api/projects/${encodeURIComponent(projectId)}/git/generate-commit-message`,
      worktreePath,
    ),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    },
  );
  return generateCommitMessageResponseSchema.parse(await response.json());
}

/**
 * Pushes the current local branch through its upstream or a selected existing remote.
 *
 * @param projectId - Public project UUID whose repository is pushed.
 * @param remote - Null to use the current upstream, or a remote name for first push.
 * @returns Push destination and refreshed repository status.
 */
export async function pushProjectChanges(
  projectId: string,
  remote: string | null,
  worktreePath?: string | null,
): Promise<PushProjectChangesResponse> {
  const body = pushProjectChangesRequestSchema.parse({ remote });
  const response = await request(
    workspaceUrl(`/api/projects/${encodeURIComponent(projectId)}/git/push`, worktreePath),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  return pushProjectChangesResponseSchema.parse(await response.json());
}

/**
 * Loads a unified diff for one currently changed project file.
 *
 * @param projectId - Public project UUID whose working tree is inspected.
 * @param path - Workspace-relative path returned by `getProjectChanges`.
 * @param signal - Optional cancellation signal for selection changes or refresh.
 * @returns A bounded read-only text or binary diff.
 */
export async function getProjectFileDiff(
  projectId: string,
  path: string,
  signal?: AbortSignal,
  worktreePath?: string | null,
): Promise<ProjectFileDiff> {
  const search = new URLSearchParams(getProjectFileDiffQuerySchema.parse({ path }));
  const response = await request(
    workspaceUrl(
      `/api/projects/${encodeURIComponent(projectId)}/changes/diff?${search.toString()}`,
      worktreePath,
    ),
    signal ? { signal } : undefined,
  );
  return getProjectFileDiffResponseSchema.parse(await response.json()).diff;
}

/**
 * Loads current text content for one project file preview.
 *
 * @param projectId - Public project UUID whose root contains the file.
 * @param path - Workspace-relative path selected from a Session surface.
 * @param signal - Optional cancellation signal for selection changes or panel disposal.
 * @returns Bounded current UTF-8 file content.
 */
export async function getProjectFilePreview(
  projectId: string,
  path: string,
  signal?: AbortSignal,
  worktreePath?: string | null,
): Promise<ProjectFilePreview> {
  const search = new URLSearchParams(getProjectFilePreviewQuerySchema.parse({ path }));
  const response = await request(
    workspaceUrl(
      `/api/projects/${encodeURIComponent(projectId)}/files/preview?${search.toString()}`,
      worktreePath,
    ),
    signal ? { signal } : undefined,
  );
  return getProjectFilePreviewResponseSchema.parse(await response.json()).file;
}

/**
 * Reads a direct-directory page, including ignored files but excluding Git internals and symlinks.
 * @param projectId - Registered project UUID.
 * @param path - Empty/relative primary-root path or approved attached-root absolute path.
 * @param offset - Continuation offset from the previous page; zero starts a new listing.
 * @param signal - Cancels obsolete selections or hidden pages.
 * @param worktreePath - Optional working tree replacing the primary root.
 * @returns Sorted children and an explicit next offset; unavailable/unsafe paths reject.
 */
export async function listProjectDirectory(
  projectId: string,
  path: string,
  offset = 0,
  signal?: AbortSignal,
  worktreePath?: string | null,
): Promise<ProjectDirectoryPage> {
  const query = listProjectDirectoryQuerySchema.parse({ path, offset });
  const search = new URLSearchParams({
    path: query.path,
    offset: String(query.offset),
    limit: String(query.limit),
  });
  const response = await request(
    workspaceUrl(
      `/api/projects/${encodeURIComponent(projectId)}/directories?${search}`,
      worktreePath,
    ),
    signal ? { signal } : undefined,
  );
  return listProjectDirectoryResponseSchema.parse(await response.json()).directory;
}

/**
 * Searches files and directories in one registered project for a composer mention.
 *
 * @param projectId - Public project UUID whose root is searched.
 * @param query - Case-insensitive fuzzy query; an empty value returns initial candidates.
 * @param signal - Optional cancellation signal for a superseded composer query.
 * @returns Up to 20 ranked workspace-relative file and directory paths.
 */
export async function searchProjectFiles(
  projectId: string,
  query: string,
  signal?: AbortSignal,
  worktreePath?: string | null,
): Promise<ProjectFile[]> {
  const search = new URLSearchParams(searchProjectFilesQuerySchema.parse({ query }));
  const response = await request(
    workspaceUrl(
      `/api/projects/${encodeURIComponent(projectId)}/files?${search.toString()}`,
      worktreePath,
    ),
    signal ? { signal } : undefined,
  );
  return searchProjectFilesResponseSchema.parse(await response.json()).files;
}

/**
 * Loads environment-specific defaults for the create-project form.
 *
 * @param signal - Optional cancellation signal for dialog disposal.
 * @returns Defaults such as the video project parent directory; reading creates nothing.
 */
export async function getProjectCreationOptions(
  signal?: AbortSignal,
): Promise<ProjectCreationOptions> {
  const response = await request("/api/projects/creation-options", signal ? { signal } : undefined);
  return getProjectCreationOptionsResponseSchema.parse(await response.json()).options;
}

/**
 * Registers an existing work directory or creates a new video project directory.
 *
 * @param input - Work directories and optional display name, or video name, parent and defaults.
 * @returns The new or existing canonical project record.
 * @throws {MeerkatApiError} When validation fails, the target directory exists or is not writable.
 */
export async function createProject(input: CreateProjectRequest): Promise<Project> {
  const body = createProjectRequestSchema.parse(input);
  const response = await request("/api/projects", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return createProjectResponseSchema.parse(await response.json()).project;
}

/**
 * Updates a project's display name or directories without moving local files.
 *
 * @param projectId - Public project UUID.
 * @param input - Changed name or directories; omitted fields retain their current values.
 * @returns The updated canonical project record.
 * @throws {MeerkatApiError} When directory validation fails or active Sessions block a directory edit.
 */
export async function updateProject(
  projectId: string,
  input: UpdateProjectRequest,
): Promise<Project> {
  const body = updateProjectRequestSchema.parse(input);
  const response = await request(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return updateProjectResponseSchema.parse(await response.json()).project;
}

/** Changes project navigation visibility while preserving its Sessions and local files. */
export async function setProjectArchived(projectId: string, archived: boolean): Promise<Project> {
  const body = archiveProjectRequestSchema.parse({ archived });
  const response = await request(`/api/projects/${encodeURIComponent(projectId)}/archive`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return archiveProjectResponseSchema.parse(await response.json()).project;
}

/**
 * 保存项目在导航列表中的置顶状态，不改变手动顺序。
 * @param projectId - 已登记的项目 ID。
 * @param pinned - 是否置顶。
 * @returns 保存后的项目；请求失败时抛出 API 错误。
 */
export async function setProjectPinned(projectId: string, pinned: boolean): Promise<Project> {
  const body = pinProjectRequestSchema.parse({ pinned });
  const response = await request(`/api/projects/${encodeURIComponent(projectId)}/pin`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return pinProjectResponseSchema.parse(await response.json()).project;
}

/**
 * Removes an unused project registration without deleting source files.
 *
 * @param projectId - Public project UUID.
 */
export async function deleteProject(projectId: string): Promise<void> {
  await request(`/api/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
}
