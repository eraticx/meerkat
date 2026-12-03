import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { worktreeDirectoryName } from "@meerkat/protocol";
import type {
  CreateProjectWorktreeRequest,
  GitWorktree,
  ProjectWorktrees,
  RemoveProjectWorktreeRequest,
  WorktreeRemovalPreview,
} from "@meerkat/protocol";
import type { MeerkatDatabase } from "../storage/database.js";
import type { ProjectRepository } from "./repository.js";
import { sessionTable } from "../storage/schema.js";
import { ApiServiceError } from "../server/errors.js";
import {
  readGitWorktrees,
  resolveGitWorktree,
  runWorktreeGit,
  withWorktreeRepository,
  worktreeRepository,
} from "./git-worktrees.js";
import {
  canonicalFuturePath,
  containsPath,
  ignoredFileSignatures,
  validateWorktreeTarget,
} from "./worktree-paths.js";

/** Coordinates Git directory management with project registration, Session references and Git writes. */
export class ProjectWorktreeService {
  private readonly removing = new Set<string>();
  private readonly users = new Map<string, number>();

  public constructor(
    private readonly database: MeerkatDatabase,
    private readonly projects: ProjectRepository,
    private readonly directory: string,
  ) {}

  /** Rejects new references to a directory while its removal is pending; call immediately before persistence. */
  public assertAvailable(path: string): void {
    if ([...this.removing].some((root) => containsPath(root, path)))
      throw new ApiServiceError("INVALID_REQUEST", "该工作树正在删除，请重新选择工作位置。");
  }

  /** Holds a short directory lease through Git writes or asynchronous registration; removal rejects active leases. */
  public async use<T>(path: string, action: () => T | Promise<T>): Promise<T> {
    this.assertAvailable(path);
    this.users.set(path, (this.users.get(path) ?? 0) + 1);
    try {
      return await action();
    } finally {
      const count = (this.users.get(path) ?? 1) - 1;
      if (count) this.users.set(path, count);
      else this.users.delete(path);
    }
  }

  /** Lists entries and a proposed full target path without creating anything. */
  public async list(projectId: string, root: string): Promise<ProjectWorktrees> {
    const suggestedPath = this.defaultPath(projectId, root, "worktree");
    try {
      return {
        supported: true,
        reason: null,
        suggestedPath,
        worktrees: await readGitWorktrees(root),
      };
    } catch {
      return {
        supported: false,
        reason: "工作树管理需要可用的 Git 工作树根目录。",
        suggestedPath,
        worktrees: [],
      };
    }
  }

  /** Resolves a selected directory and rejects a concurrent removal; null preserves project behavior. */
  public async resolve(root: string, selected?: string | null): Promise<string> {
    const path = selected ? await resolveGitWorktree(root, selected) : await realpath(root);
    this.assertAvailable(path);
    return path;
  }

  /** Creates a new branch only after an explicit request, preserving every pre-existing directory on failure. */
  public async create(
    projectId: string,
    root: string,
    input: CreateProjectWorktreeRequest,
  ): Promise<GitWorktree> {
    const repository = await worktreeRepository(root);
    return withWorktreeRepository(repository, () =>
      this.use(root, async () => {
        const baseRoot = await this.resolve(root, input.worktreePath);
        let commit: string;
        try {
          const branch = (
            await runWorktreeGit(root, ["check-ref-format", "--branch", input.branch])
          ).trim();
          if (branch !== input.branch || input.branch.startsWith("-")) throw new Error("branch");
          commit = (
            await runWorktreeGit(baseRoot, [
              "rev-parse",
              "--verify",
              "--end-of-options",
              `${input.startPoint}^{commit}`,
            ])
          ).trim();
        } catch {
          throw new ApiServiceError(
            "INVALID_REQUEST",
            "分支名称或基准提交无效，请确认仓库已有提交。",
          );
        }
        const entries = await readGitWorktrees(root);
        const roots = await this.projectRoots();
        const target = await validateWorktreeTarget(
          input.targetPath ?? this.defaultPath(projectId, root, input.branch),
          [...entries.map((item) => item.path), ...roots],
          [repository, ...(await this.protectedRoots())],
        );
        if (containsPath(target, await canonicalFuturePath(this.directory)))
          throw new ApiServiceError(
            "INVALID_REQUEST",
            "目标不能覆盖应用的工作树存储根目录，请选择其下的独立子目录。",
          );
        this.assertAvailable(target);
        return this.use(target, async () => {
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          // Recheck after creating parents, which may have been concurrently replaced outside the app.
          const verifiedTarget = await validateWorktreeTarget(
            target,
            [...entries.map((item) => item.path), ...(await this.projectRoots())],
            [repository, ...(await this.protectedRoots())],
          );
          if (verifiedTarget !== target)
            throw new ApiServiceError("INVALID_REQUEST", "目标目录发生变化，请重新选择。");
          try {
            await runWorktreeGit(root, [
              "worktree",
              "add",
              "-b",
              input.branch,
              "--",
              target,
              commit,
            ]);
          } catch {
            throw new ApiServiceError(
              "INVALID_REQUEST",
              "工作树创建失败，请检查分支重名、目录权限或 Git 状态；已有文件会保留。",
            );
          }
          const created = (await readGitWorktrees(root)).find((item) => item.path === target);
          if (!created)
            throw new ApiServiceError(
              "INVALID_REQUEST",
              "工作树已创建但无法刷新，请重新读取列表。",
            );
          return created;
        });
      }),
    );
  }

  /** Previews exact removal scope, including archived/cross-project references and ignored local files. */
  public async preview(root: string, path: string): Promise<WorktreeRemovalPreview> {
    const canonical = await canonicalFuturePath(resolve(path));
    const entries = await readGitWorktrees(root);
    const worktree = entries.find((item) => item.path === canonical);
    if (!worktree)
      throw new ApiServiceError("INVALID_REQUEST", "该目录已不在仓库工作树列表中，请刷新。");
    const blockers: string[] = [];
    if (worktree.isMain) blockers.push("主工作树不能删除。");
    if (entries.some((item) => item.path !== canonical && containsPath(canonical, item.path)))
      blockers.push("该目录包含其他已登记工作树，不能删除。");
    if (!worktree.available || worktree.prunable)
      blockers.push("工作树不可用，请使用 Git 处理失效登记。");
    if (worktree.locked) blockers.push("工作树已锁定，请先自行解锁。");
    const projects = this.projects.list();
    const roots = await this.projectRoots();
    if (roots.some((item) => containsPath(canonical, item)))
      blockers.push("该目录包含已注册项目，请先移除项目注册。");
    if ([...this.users].some(([item, count]) => count > 0 && containsPath(canonical, item)))
      blockers.push("工作树正在执行操作，请稍后重试。");
    if (containsPath(canonical, await canonicalFuturePath(this.directory)))
      blockers.push("工作树存储根目录不能删除，请选择具体工作树。");
    if (
      (await this.protectedRoots()).some(
        (item) => containsPath(canonical, item) || containsPath(item, canonical),
      )
    )
      blockers.push("该目录包含应用运行数据，不能删除。");
    const sessions: WorktreeRemovalPreview["sessions"] = [];
    for (const session of this.database.orm.select().from(sessionTable).all()) {
      const registered = projects.find((project) => project.id === session.projectId)?.rootPath;
      const selected = session.workDirectory ?? registered;
      if (selected && containsPath(canonical, await canonicalFuturePath(selected)))
        sessions.push({
          sessionId: session.sessionId,
          name: session.title,
          archived: session.archived,
        });
    }
    if (sessions.length)
      blockers.push("仍有会话使用此工作树，请先切换工作位置或删除会话（含归档会话）。");
    let ignoredPaths: string[] = [];
    let signatures: string[] = [];
    if (worktree.available && !worktree.prunable) {
      try {
        const status = await runWorktreeGit(canonical, [
          "status",
          "--porcelain=v1",
          "-z",
          "--untracked-files=all",
        ]);
        if (status) blockers.push("存在未提交、冲突或未跟踪文件，请先处理。");
        const submodules = await runWorktreeGit(canonical, ["ls-files", "--stage", "-z"]);
        if (submodules.split("\0").some((item) => item.startsWith("160000 ")))
          blockers.push("包含子模块，首版不提供强制删除。");
        ignoredPaths = (
          await runWorktreeGit(canonical, [
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
          ])
        )
          .split("\0")
          .filter(Boolean);
        signatures = await ignoredFileSignatures(canonical, ignoredPaths);
      } catch {
        blockers.push("无法完整检查本地文件，请处理后重试。");
      }
    }
    const revision = createHash("sha256")
      .update(JSON.stringify({ worktree, blockers, sessions, ignoredPaths, signatures }))
      .digest("hex");
    return {
      worktree,
      blockers,
      sessions,
      ignoredPaths: ignoredPaths.slice(0, 20),
      ignoredCount: ignoredPaths.length,
      revision,
    };
  }

  /** Removes an explicitly confirmed, unchanged, clean and unreferenced linked tree without force or branch deletion. */
  public async remove(root: string, input: RemoveProjectWorktreeRequest): Promise<void> {
    const repository = await worktreeRepository(root);
    await withWorktreeRepository(repository, async () => {
      const path = await resolveGitWorktree(root, input.path);
      this.assertAvailable(path);
      this.removing.add(path);
      try {
        const preview = await this.preview(root, path);
        if (preview.blockers.length)
          throw new ApiServiceError("INVALID_REQUEST", preview.blockers.join(" "));
        if (preview.revision !== input.revision)
          throw new ApiServiceError("INVALID_REQUEST", "工作树状态已变化，请重新预览并确认删除。");
        if (preview.ignoredCount && !input.confirmIgnoredFiles)
          throw new ApiServiceError("INVALID_REQUEST", "请确认忽略的本地文件也将被移除。");
        try {
          await runWorktreeGit(root, ["worktree", "remove", "--", path]);
        } catch {
          throw new ApiServiceError(
            "INVALID_REQUEST",
            "Git 拒绝删除工作树，请刷新并处理本地状态。目录不会被强制删除。",
          );
        }
      } finally {
        this.removing.delete(path);
      }
    });
  }

  /** Builds a fresh readable default without touching existing roots or user-selected paths. */
  private defaultPath(projectId: string, root: string, branch: string): string {
    const projectName = this.projects.get(projectId)?.name ?? basename(root);
    return join(
      this.directory,
      worktreeDirectoryName(projectName, projectId),
      worktreeDirectoryName(branch, randomUUID()),
    );
  }

  private async projectRoots(): Promise<string[]> {
    return Promise.all(
      this.projects
        .list()
        .flatMap((item) =>
          [item.rootPath, ...(item.additionalRootPaths ?? [])].map((root) =>
            canonicalFuturePath(root),
          ),
        ),
    );
  }

  private async protectedRoots(): Promise<string[]> {
    const root = dirname(this.directory);
    return Promise.all(
      [
        "AGENTS.md",
        "meerkat.json",
        "layout.version",
        "db",
        "sessions",
        "attachments",
        "logs",
        "pi",
        "skills",
        "default-workspace",
        "project-workspace",
        "command-output",
        "video-projects",
      ].map((item) => canonicalFuturePath(join(root, item))),
    );
  }
}
