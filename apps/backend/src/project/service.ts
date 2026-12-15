import { randomUUID } from "node:crypto";
import { mkdir, realpath, rm, rmdir, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";

import { eq } from "drizzle-orm";

import type {
  CommitProjectChangesRequest,
  CommitProjectChangesResponse,
  GenerateCommitMessageRequest,
  GenerateCommitMessageResponse,
  CreateVideoProjectRequest,
  Project,
  ProjectChanges,
  ProjectContext,
  ProjectCreationOptions,
  ListProjectDirectoryQuery,
  ProjectDirectoryPage,
  ProjectFile,
  ProjectFileDiff,
  ProjectFilePreview,
  PushProjectChangesRequest,
  PushProjectChangesResponse,
  UpdateProjectRequest,
  VideoProjectConfig,
} from "@meerkat/protocol";

import type { ResolvedSessionModel } from "../model/configure.js";
import { ApiServiceError } from "../server/errors.js";
import type { MeerkatDatabase } from "../storage/database.js";
import { sessionTable } from "../storage/schema.js";
import {
  generateProjectCommitMessage,
  ProjectCommitMessageGenerationError,
} from "./commit-message-generator.js";
import { searchProjectFilePaths } from "./file-search.js";
import { ProjectDirectoryNotReadableError, readProjectDirectory } from "./directory-browser.js";
import { ProjectFileNotPreviewableError, readProjectFilePreview } from "./file-preview.js";
import { commitProjectChanges, pushProjectChanges } from "./git-operations.js";
import { ProjectWorktreeService } from "./worktree-service.js";
import { ProjectAccess } from "./access.js";
import { ProjectRepository } from "./repository.js";
import { readGitBranch, readProjectChanges, readProjectFileDiff } from "./git-review.js";

/** Signals that a requested project does not exist. */
export class ProjectNotFoundError extends Error {}

/** Signals that a project path is missing or does not resolve to a directory. */
export class InvalidProjectPathError extends Error {}

/** Signals that another registered project already owns the requested canonical directory. */
export class ProjectPathConflictError extends Error {}

/** Signals that a new video project's target directory already exists. */
export class ProjectDirectoryExistsError extends Error {}

/** Signals that the OS refused to create a new video project directory. */
export class ProjectDirectoryPermissionError extends Error {}

/** Signals that a project cannot be removed while Sessions still reference it. */
export class ProjectInUseError extends Error {}

/** Signals that a project reorder no longer matches the complete persisted project list. */
export class ProjectOrderConflictError extends Error {}

/** Registers canonical user-approved roots for workspace-scoped model tools. */
export class ProjectService {
  public readonly access = new ProjectAccess();
  private readonly deleting = new Set<string>();
  private readonly repository: ProjectRepository;
  public readonly worktrees: ProjectWorktreeService;
  public constructor(
    private readonly database: MeerkatDatabase,
    private readonly workspaceDirectory: string,
    worktreesDirectory: string,
    private readonly videoProjectsDirectory: string,
    private readonly onProjectVisibilityChanged: (projectId: string) => void,
  ) {
    this.repository = new ProjectRepository(database);
    this.worktrees = new ProjectWorktreeService(database, this.repository, worktreesDirectory);
  }

  /** @returns Environment-specific create-project defaults; reading creates no directory. */
  public getCreationOptions(): ProjectCreationOptions {
    return { video: { defaultParentPath: this.videoProjectsDirectory } };
  }

  /** @returns Registered projects in user-defined order. */
  public listProjects(): Project[] {
    return this.repository.list();
  }

  /**
   * Atomically replaces the complete project order.
   *
   * @param projectIds - Every registered project UUID in the requested order.
   * @throws {ProjectOrderConflictError} When the submitted IDs are stale, missing or duplicated.
   */
  public async reorderProjects(projectIds: readonly string[]): Promise<void> {
    if (!this.repository.reorder(projectIds)) throw new ProjectOrderConflictError();
  }

  /**
   * 为已登记的项目创建缺失的内部工作目录。
   *
   * @returns A promise that resolves after every registered project workspace exists.
   */
  public async initializeWorkspaces(): Promise<void> {
    for (const { id } of this.listProjects()) {
      await this.ensureProjectWorkspace(id);
    }
  }

  /**
   * Registers one existing directory or returns its prior record.
   *
   * @param rootPath - User-selected absolute or relative directory path.
   * @param additionalRootPaths - Additional existing directories; canonical duplicates are removed.
   * @param displayName - Display name for a new project; blank or omitted uses the primary directory name.
   * @returns The persisted project and whether it was newly created; existing names are preserved.
   * @throws {InvalidProjectPathError} When the path cannot be resolved to a directory.
   */
  public async registerProject(
    rootPath: string,
    additionalRootPaths: readonly string[] = [],
    displayName?: string,
  ): Promise<{ project: Project; created: boolean }> {
    const canonicalPath = await resolveProjectDirectory(rootPath);
    const additionalRoots = [
      ...new Set(await Promise.all(additionalRootPaths.map(resolveProjectDirectory))),
    ].filter((root) => root !== canonicalPath);
    const name = displayName?.trim() || basename(canonicalPath);
    if (!name) throw new InvalidProjectPathError();
    const candidate: Project = {
      id: randomUUID().replaceAll("-", ""),
      name,
      rootPath: canonicalPath,
      ...(additionalRoots.length ? { additionalRootPaths: additionalRoots } : {}),
      createdAt: new Date().toISOString(),
      pinned: false,
      archived: false,
      type: "work",
    };
    const project = await this.worktrees.use(canonicalPath, () => {
      for (const root of [canonicalPath, ...additionalRoots]) this.worktrees.assertAvailable(root);
      const existing = this.repository.findByRootPath(canonicalPath);
      if (
        existing &&
        (existing.type === "video" ||
          JSON.stringify(existing.additionalRootPaths ?? []) !== JSON.stringify(additionalRoots))
      )
        throw new ProjectPathConflictError();
      return existing ?? this.repository.create(candidate);
    });
    await this.ensureProjectWorkspace(project.id);
    return { project, created: project.id === candidate.id };
  }

  /**
   * Creates a new directory `<parent>/<name>` and registers it as a video project.
   *
   * The parent may already contain other projects; only the final directory must be new. Creation
   * never overwrites, merges or renames an existing directory, initializes Git or calls a model.
   *
   * @param input - Validated name, optional existing parent directory and video defaults.
   * @returns The persisted video project.
   * @throws {InvalidProjectPathError} When the selected parent is missing or not a directory.
   * @throws {ProjectDirectoryExistsError} When the final project directory already exists.
   * @throws {ProjectDirectoryPermissionError} When the directory cannot be created.
   */
  public async createVideoProject(input: CreateVideoProjectRequest): Promise<Project> {
    let parent = input.parentPath;
    if (!parent) {
      parent = this.videoProjectsDirectory;
      await mkdir(parent, { recursive: true, mode: 0o700 }).catch((error: unknown) => {
        throw mapCreateDirectoryError(error);
      });
    }
    const target = join(await resolveProjectDirectory(parent), input.name);
    // Exclusive non-recursive creation also resolves concurrent requests for the same directory.
    await mkdir(target, { mode: 0o755 }).catch((error: unknown) => {
      throw mapCreateDirectoryError(error);
    });
    let registered = false;
    try {
      const rootPath = await realpath(target);
      const candidate: Project = {
        id: randomUUID().replaceAll("-", ""),
        name: input.name,
        rootPath,
        createdAt: new Date().toISOString(),
        pinned: false,
        archived: false,
        type: "video",
        videoConfig: input.videoConfig,
      };
      await this.worktrees.use(rootPath, () => {
        this.worktrees.assertAvailable(rootPath);
        if (this.repository.findByRootPath(rootPath)) throw new ProjectPathConflictError();
        this.repository.create(candidate);
      });
      registered = true;
      await this.ensureProjectWorkspace(candidate.id);
      return candidate;
    } catch (error) {
      // Remove only the directory created above; rmdir refuses non-empty directories.
      if (!registered) await rmdir(target).catch(() => undefined);
      throw error;
    }
  }

  /**
   * 保存项目名称与目录；仅改名时不访问文件系统或重新绑定会话工作区。
   *
   * @param projectId - 已登记的项目 ID。
   * @param input - 已校验的名称、主要目录或完整附加目录列表；省略字段保留原值。
   * @returns 保存后的完整项目；名称变化不会重命名本地目录。
   * @throws {ProjectNotFoundError} 项目不存在。
   * @throws {InvalidProjectPathError} 待绑定的目录不可用。
   * @throws {ProjectPathConflictError} 主要目录已被其他项目占用。
   */
  public async updateProject(projectId: string, input: UpdateProjectRequest): Promise<Project> {
    return this.access.use(projectId, () => {
      const project = this.getProject(projectId);
      if (input.rootPath !== undefined || input.additionalRootPaths !== undefined)
        return this.relinkUnlocked(
          projectId,
          input.rootPath ?? project.rootPath,
          input.additionalRootPaths,
          input.name,
        );
      const updated = this.repository.update({ ...project, name: input.name ?? project.name });
      if (!updated) throw new ProjectNotFoundError();
      return updated;
    });
  }

  /**
   * Reports whether a relink request only appends attached directories to the stored project.
   * Paths are compared as submitted; any normalization difference is treated as a non-additive change.
   * @param projectId - Public project UUID.
   * @param rootPath - Requested primary directory; omission keeps the current primary root.
   * @param additionalRootPaths - Requested attached directories; omission keeps existing roots.
   * @returns True when the primary directory is unchanged and every existing attached root is kept.
   * @throws {ProjectNotFoundError} When the project does not exist.
   */
  public isAdditiveRelink(
    projectId: string,
    rootPath?: string,
    additionalRootPaths?: readonly string[],
  ): boolean {
    const project = this.getProject(projectId);
    if (rootPath !== undefined && project.rootPath !== rootPath) return false;
    if (additionalRootPaths === undefined) return true;
    return (project.additionalRootPaths ?? []).every((root) => additionalRootPaths.includes(root));
  }

  /** Validates all requested directories before atomically persisting them with an optional name. */
  private async relinkUnlocked(
    projectId: string,
    rootPath: string,
    additionalRootPaths?: readonly string[],
    displayName?: string,
  ): Promise<Project> {
    const previous = this.getProject(projectId);
    const canonicalPath = await resolveProjectDirectory(rootPath);
    const additionalRoots =
      additionalRootPaths === undefined
        ? undefined
        : [...new Set(await Promise.all(additionalRootPaths.map(resolveProjectDirectory)))].filter(
            (root) => root !== canonicalPath,
          );
    if (previous.rootPath !== canonicalPath) {
      await this.access.assertRelink(projectId, canonicalPath);
      const selections = this.database.orm
        .select({ path: sessionTable.workDirectory })
        .from(sessionTable)
        .where(eq(sessionTable.projectId, projectId))
        .all();
      for (const selected of new Set(selections.flatMap(({ path }) => (path ? [path] : [])))) {
        try {
          await this.worktrees.resolve(canonicalPath, selected);
        } catch {
          throw new ApiServiceError(
            "INVALID_REQUEST",
            "已有会话绑定其他仓库的工作树，请先将这些会话切回项目目录，再更换主要目录。",
          );
        }
      }
    }
    await this.ensureProjectWorkspace(projectId);
    return this.worktrees.use(canonicalPath, () => {
      const project = this.getProject(projectId);
      const attached = (additionalRoots ?? project.additionalRootPaths ?? []).filter(
        (root) => root !== canonicalPath,
      );
      if (project.type === "video" && attached.length)
        throw new ApiServiceError("INVALID_REQUEST", "视频创作项目仅支持一个目录。");
      for (const root of [canonicalPath, ...attached]) this.worktrees.assertAvailable(root);
      const existing = this.repository.findByRootPath(canonicalPath);
      if (existing && existing.id !== projectId) throw new ProjectPathConflictError();
      const updated = this.repository.update({
        ...project,
        name: displayName ?? project.name,
        rootPath: canonicalPath,
        additionalRootPaths: attached,
      });
      if (!updated) throw new ProjectNotFoundError();
      return updated;
    });
  }

  /**
   * Persists project visibility without changing its root or associated Sessions.
   *
   * @param projectId - Registered project UUID.
   * @param archived - Whether to hide the project from active navigation.
   * @returns The updated persisted project.
   * @throws {ProjectNotFoundError} When the project was removed.
   */
  public async setArchived(projectId: string, archived: boolean): Promise<Project> {
    const previous = this.getProject(projectId);
    const updated = this.repository.update({ ...previous, archived });
    if (!updated) throw new ProjectNotFoundError();
    if (updated.archived !== previous.archived) this.onProjectVisibilityChanged(projectId);
    return updated;
  }

  /**
   * 保存项目置顶状态，保留手动顺序、会话和目录。
   * @param projectId - 已登记的项目 ID。
   * @param pinned - 是否在项目列表中优先展示。
   * @returns 保存后的完整项目。
   * @throws {ProjectNotFoundError} 项目已被删除。
   */
  public async setPinned(projectId: string, pinned: boolean): Promise<Project> {
    const updated = this.repository.update({ ...this.getProject(projectId), pinned });
    if (!updated) throw new ProjectNotFoundError();
    return updated;
  }

  /**
   * Updates editable defaults of one active video project without touching its directory.
   *
   * @param projectId - Registered video project UUID.
   * @param videoConfig - Complete validated frame configuration.
   * @returns The persisted project.
   * @throws {ProjectNotFoundError} When the project was removed.
   * @throws {ApiServiceError} When the project is not an active video project.
   */
  public async updateVideoConfig(
    projectId: string,
    videoConfig: VideoProjectConfig,
  ): Promise<Project> {
    const project = this.getProject(projectId);
    if (project.type !== "video")
      throw new ApiServiceError("INVALID_REQUEST", "仅视频创作项目支持画面配置。");
    if (project.archived)
      throw new ApiServiceError("INVALID_REQUEST", "项目已归档，请先恢复后再编辑。");
    const updated = this.repository.update({ ...project, videoConfig });
    if (!updated) throw new ProjectNotFoundError();
    return updated;
  }

  /**
   * Removes an unused project registration and its Backend-owned internal directory.
   *
   * @param projectId - Public project UUID.
   * @throws {ProjectNotFoundError} When the project does not exist.
   * @throws {ProjectInUseError} When Sessions still reference the project.
   */
  public async deleteProject(projectId: string): Promise<void> {
    return this.access.use(projectId, () => this.deleteUnlocked(projectId));
  }

  private async deleteUnlocked(projectId: string): Promise<void> {
    this.access.assertDelete(projectId);
    this.getProject(projectId);
    this.deleting.add(projectId);
    try {
      const session = this.database.orm
        .select({ id: sessionTable.sessionId })
        .from(sessionTable)
        .where(eq(sessionTable.projectId, projectId))
        .get();
      if (session) throw new ProjectInUseError();
      this.repository.delete(projectId);
      await rm(this.projectWorkspacePath(projectId), { recursive: true, force: true });
    } finally {
      this.deleting.delete(projectId);
    }
  }

  /**
   * Resolves one persisted project for a Session operation.
   *
   * @param projectId - Public project UUID.
   * @returns The registered project.
   * @throws {ProjectNotFoundError} When no matching project exists.
   */
  public getProject(projectId: string): Project {
    const project = this.repository.get(projectId);
    if (!project || this.deleting.has(projectId)) throw new ProjectNotFoundError();
    return project;
  }

  /**
   * Resolves an available canonical project root for a Session operation.
   *
   * @param projectId - Public project UUID.
   * @param worktreePath - Optional Git-registered root in the same repository; null uses the project.
   * @returns The current canonical directory path; unavailable selections never fall back.
   * @throws {ProjectNotFoundError} When the project does not exist.
   * @throws {InvalidProjectPathError} When the registered directory is no longer available.
   */
  public async resolveProjectRoot(
    projectId: string,
    worktreePath?: string | null,
  ): Promise<string> {
    const project = this.getProject(projectId);
    if (worktreePath && project.type === "video")
      throw new ApiServiceError("INVALID_REQUEST", "视频创作项目不支持 Git 工作树。");
    const root = await resolveProjectDirectory(project.rootPath);
    return this.worktrees.resolve(root, worktreePath);
  }

  /**
   * Resolves every approved root; a selected worktree replaces only the primary directory.
   * @returns Canonical roots in primary-first order; unavailable attached directories reject access.
   */
  public async resolveProjectRoots(
    projectId: string,
    worktreePath?: string | null,
  ): Promise<string[]> {
    const project = this.getProject(projectId);
    const primary = await this.resolveProjectRoot(projectId, worktreePath);
    const additional = await Promise.all(
      (project.additionalRootPaths ?? []).map(resolveProjectDirectory),
    );
    for (const root of additional) this.worktrees.assertAvailable(root);
    return [primary, ...additional.filter((root) => root !== primary)];
  }

  /**
   * Reads the current filesystem and Git context for one registered project.
   *
   * @param projectId - Public project UUID.
   * @returns The canonical project path and current branch, or null when no branch is available.
   * @throws {ProjectNotFoundError} When no matching project exists.
   */
  public async getProjectContext(
    projectId: string,
    worktreePath?: string | null,
  ): Promise<ProjectContext> {
    const project = this.getProject(projectId);
    const rootPath = worktreePath
      ? await this.resolveProjectRoot(projectId, worktreePath)
      : project.rootPath;
    const available = await isAvailableDirectory(rootPath);
    return {
      rootPath,
      available,
      gitBranch: available ? await readGitBranch(rootPath) : null,
    };
  }

  /**
   * Searches current project files and directories for a composer mention.
   *
   * @param projectId - Public project UUID whose canonical root is searched.
   * @param query - Case-insensitive ordered-character query, which may be empty.
   * @returns Up to 20 references across all roots; attached files carry absolute paths.
   * @throws {ProjectNotFoundError} When no matching project exists.
   * @throws {InvalidProjectPathError} When the registered directory is unavailable.
   */
  public async searchProjectFiles(
    projectId: string,
    query: string,
    worktreePath?: string | null,
  ): Promise<ProjectFile[]> {
    const roots = await this.resolveProjectRoots(projectId, worktreePath);
    const results = await Promise.all(roots.map((root) => searchProjectFilePaths(root, query)));
    const files: ProjectFile[] = [];
    const seen = new Set<string>();
    // Interleave roots so the primary directory cannot crowd attached directories out of the picker.
    for (let index = 0; index < 20 && files.length < 20; index += 1) {
      for (let rootIndex = 0; rootIndex < roots.length && files.length < 20; rootIndex += 1) {
        const file = results[rootIndex]?.[index];
        const root = roots[rootIndex];
        if (!file || !root) continue;
        const absolutePath = join(root, file.path);
        if (seen.has(absolutePath)) continue;
        seen.add(absolutePath);
        files.push({ ...file, path: rootIndex === 0 ? file.path : absolutePath });
      }
    }
    return files;
  }

  /**
   * Lists direct children inside one approved project root; never follows directory symlinks.
   * @param projectId - Registered project UUID.
   * @param query - Primary-relative or attached-root absolute directory and pagination.
   * @param worktreePath - Optional registered working tree replacing the primary root.
   * @returns A bounded page using the same path references as file search and preview.
   * @throws {ProjectDirectoryNotReadableError} For unavailable or out-of-bound directory selections.
   */
  public async listProjectDirectory(
    projectId: string,
    query: ListProjectDirectoryQuery,
    worktreePath?: string | null,
  ): Promise<ProjectDirectoryPage> {
    const roots = await this.resolveProjectRoots(projectId, worktreePath);
    const root = isAbsolute(query.path)
      ? [...roots]
          .sort((left, right) => right.length - left.length)
          .find((candidate) => {
            const local = relative(candidate, query.path);
            return local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
          })
      : roots[0];
    if (!root) throw new ProjectDirectoryNotReadableError();
    const page = await readProjectDirectory(root, {
      ...query,
      path: isAbsolute(query.path) ? relative(root, query.path) : query.path,
    });
    const reference = (path: string) => (root === roots[0] ? path : join(root, path));
    return {
      ...page,
      path: reference(page.path),
      parentPath: page.parentPath === null ? null : reference(page.parentPath),
      entries: page.entries.map((entry) => ({ ...entry, path: reference(entry.path) })),
    };
  }

  /**
   * Reads one current project file for the desktop preview surface.
   *
   * @param projectId - Public project UUID whose canonical root contains the file.
   * @param path - Primary-relative or attached-root absolute path; preview stays within its root.
   * @returns Bounded current UTF-8 file content.
   * @throws {ProjectNotFoundError} When no matching project exists.
   * @throws {InvalidProjectPathError} When the registered directory is unavailable.
   */
  public async getProjectFilePreview(
    projectId: string,
    path: string,
    worktreePath?: string | null,
  ): Promise<ProjectFilePreview> {
    const roots = await this.resolveProjectRoots(projectId, worktreePath);
    const root = isAbsolute(path)
      ? roots.find((candidate) => {
          const local = relative(candidate, path);
          return local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
        })
      : roots[0];
    if (!root) throw new ProjectFileNotPreviewableError();
    const file = await readProjectFilePreview(root, isAbsolute(path) ? relative(root, path) : path);
    return { ...file, path };
  }

  /**
   * Reads uncommitted Git changes under one registered project root.
   *
   * @param projectId - Public project UUID whose working tree is inspected.
   * @returns Read-only repository state and changed file summaries.
   * @throws {ProjectNotFoundError} When no matching project exists.
   * @throws {InvalidProjectPathError} When the registered directory is unavailable.
   */
  public async getProjectChanges(
    projectId: string,
    worktreePath?: string | null,
  ): Promise<ProjectChanges> {
    return readProjectChanges(await this.resolveProjectRoot(projectId, worktreePath));
  }

  /**
   * Reads a unified diff for one changed file under a registered project.
   *
   * @param projectId - Public project UUID whose working tree is inspected.
   * @param path - Workspace-relative path returned by `getProjectChanges`.
   * @returns A bounded read-only file diff.
   * @throws {ProjectNotFoundError} When no matching project exists.
   * @throws {InvalidProjectPathError} When the registered directory is unavailable.
   */
  public async getProjectFileDiff(
    projectId: string,
    path: string,
    worktreePath?: string | null,
  ): Promise<ProjectFileDiff> {
    return readProjectFileDiff(await this.resolveProjectRoot(projectId, worktreePath), path);
  }

  /**
   * Generates a model-crafted Conventional Commit message from current project changes.
   *
   * @param projectId - Public project UUID whose repository is inspected.
   * @param input - Request indicating whether unstaged changes are included.
   * @param model - Resolved model client from configured model providers.
   * @param abortSignal - Signal to cancel the generation request.
   * @returns Generated message response.
   * @throws {ApiServiceError} When generation yields no usable text.
   */
  public async generateCommitMessage(
    projectId: string,
    input: GenerateCommitMessageRequest,
    model: ResolvedSessionModel,
    abortSignal: AbortSignal,
    worktreePath?: string | null,
  ): Promise<GenerateCommitMessageResponse> {
    const rootPath = await this.resolveProjectRoot(projectId, worktreePath);
    let message: string | null;
    try {
      message = await generateProjectCommitMessage(
        model,
        rootPath,
        input.includeUnstaged,
        abortSignal,
      );
    } catch (error) {
      if (error instanceof ProjectCommitMessageGenerationError) {
        return {
          message: null,
          failureReason: error.reason,
          outputLength: error.outputLength,
          outputLines: error.outputLines,
          ...error.diagnostics,
        };
      }
      throw error;
    }
    if (!message) {
      throw new ApiServiceError("MODEL_REQUEST_FAILED", "无法生成提交信息，请检查模型或重试。");
    }
    return { message, failureReason: null };
  }

  /**
   * Creates a commit from the current registered project changes.
   *
   * @param projectId - Public project UUID whose repository is updated.
   * @param input - Commit message and working-tree inclusion mode.
   * @returns Created commit identity and refreshed repository status.
   */
  public async commitProjectChanges(
    projectId: string,
    input: CommitProjectChangesRequest,
    worktreePath?: string | null,
  ): Promise<CommitProjectChangesResponse> {
    const rootPath = await this.resolveProjectRoot(projectId, worktreePath);
    return this.worktrees.use(rootPath, () => commitProjectChanges(rootPath, input));
  }

  /**
   * Pushes the current project branch to its upstream or selected remote.
   *
   * @param projectId - Public project UUID whose repository is pushed.
   * @param input - Existing upstream or selected remote destination.
   * @returns Push destination and refreshed repository status.
   */
  public async pushProjectChanges(
    projectId: string,
    input: PushProjectChangesRequest,
    worktreePath?: string | null,
  ): Promise<PushProjectChangesResponse> {
    const rootPath = await this.resolveProjectRoot(projectId, worktreePath);
    return this.worktrees.use(rootPath, () => pushProjectChanges(rootPath, input));
  }

  /**
   * 创建项目 ID 对应的内部工作目录；已有目录保持原样。
   * @param projectId 用作目录名的稳定项目 ID。
   * @returns 目录创建完成后结束；文件系统错误向上传递。
   */
  private async ensureProjectWorkspace(projectId: string): Promise<void> {
    await mkdir(this.projectWorkspacePath(projectId), { recursive: true, mode: 0o700 });
  }

  private projectWorkspacePath(projectId: string): string {
    return join(this.workspaceDirectory, projectId);
  }
}

async function resolveProjectDirectory(rootPath: string): Promise<string> {
  try {
    const canonicalPath = await realpath(rootPath);
    if (!(await stat(canonicalPath)).isDirectory()) {
      throw new InvalidProjectPathError();
    }
    return canonicalPath;
  } catch (error) {
    if (error instanceof InvalidProjectPathError) throw error;
    throw new InvalidProjectPathError();
  }
}

/** Maps directory creation failures to user-actionable project errors. */
function mapCreateDirectoryError(error: unknown): Error {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (code === "EEXIST") return new ProjectDirectoryExistsError();
  if (code === "EACCES" || code === "EPERM" || code === "EROFS")
    return new ProjectDirectoryPermissionError();
  if (code === "ENOENT" || code === "ENOTDIR") return new InvalidProjectPathError();
  return error instanceof Error ? error : new Error(String(error));
}

async function isAvailableDirectory(rootPath: string): Promise<boolean> {
  try {
    return (await stat(await realpath(rootPath))).isDirectory();
  } catch {
    return false;
  }
}
