import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { createFindToolDefinition, createLsToolDefinition } from "@earendil-works/pi-coding-agent";
import { createRegisteredToolDefinition, type AgentToolSet } from "@meerkat/tool-execution";
import {
  cleanupCommandOutputDirectory,
  createCodingTools,
  createFilePermission,
  createLocalFindOperations,
  type CommandPrefix,
  type NativeFileMutationObserver,
} from "@meerkat/agent-tools";

import { ApiServiceError } from "../server/errors.js";
import type { ProjectService } from "../project/service.js";
import type { Project } from "@meerkat/protocol";
import { createPiFileToolFactories } from "./pi-file-tools.js";
/** One resolved local execution root prepared for a Pi Session. */
export interface WorkspaceSessionContext {
  /** Stable Pi Session identifier used for workspace and external-tool routing. */
  sessionId: string;
  rootPath: string;
  /** Canonical attached directories sharing the Session file and command boundary. */
  additionalRootPaths: string[];
  /** Project association observed when resolving the root; checked again before persisting a Session. */
  projectRootsKey: string | null;
  workDirectory: string | null;
  projectId: string | null;
}

/** Resolves local workspace roots and composes Session-scoped resources. */
export class WorkspaceService {
  /**
   * @param projects - Registered project workspace resolver.
   * @param defaultWorkspaceDirectory - Root for ordinary Session workspaces.
   * @param commandOutputDirectory - Backend-owned storage for retained command output.
   */
  public constructor(
    private readonly projects: ProjectService,
    private readonly defaultWorkspaceDirectory: string,
    private readonly commandOutputDirectory: string,
  ) {}

  /**
   * Removes expired output files stored before per-Session isolation.
   *
   * @returns A promise resolved after root and per-Session directory cleanup finishes.
   */
  public async initializeCommandOutputs(): Promise<void> {
    await cleanupCommandOutputDirectory(this.commandOutputDirectory);
    const entries = await readdir(this.commandOutputDirectory, { withFileTypes: true }).catch(
      () => [],
    );
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map((entry) =>
          cleanupCommandOutputDirectory(join(this.commandOutputDirectory, entry.name)),
        ),
    );
  }

  /** Verifies that a project still exists immediately before a synchronous Session index mutation. */
  public requireProject(projectId: string | null): void {
    if (projectId) this.projects.getProject(projectId);
  }

  /** Rechecks deletion and project registration immediately before synchronous Session persistence. */
  public requireWorkspace(workspace: WorkspaceSessionContext): void {
    if (
      workspace.projectId &&
      projectRootsKey(this.projects.getProject(workspace.projectId)) !== workspace.projectRootsKey
    )
      throw new ApiServiceError("INVALID_REQUEST", "项目目录已变化，请重新选择工作位置。");
    this.requireProject(workspace.projectId);
    for (const root of [workspace.rootPath, ...workspace.additionalRootPaths])
      this.projects.worktrees.assertAvailable(root);
  }

  /** Protects the previous and next binding from deletion while an async transition may roll back. */
  public async protectBinding<T>(
    projectId: string | null,
    selected: string | null,
    action: () => Promise<T>,
  ): Promise<T> {
    const root =
      selected ??
      this.projects.listProjects().find((project) => project.id === projectId)?.rootPath;
    return root ? this.projects.worktrees.use(root, action) : action();
  }

  /**
   * Resolves or creates the local execution root for one Session.
   *
   * @param sessionId - Stable Pi Session ID used for ordinary workspace isolation.
   * @param projectId - Registered project UUID, or null for an ordinary Session.
   * @param workDirectory - Optional canonical Git-registered root; unavailable selections fail without fallback.
   * @returns The prepared root and its optional project scope.
   */
  public async prepare(
    sessionId: string,
    projectId: string | null,
    workDirectory?: string | null,
  ): Promise<WorkspaceSessionContext> {
    if (workDirectory && !projectId)
      throw new ApiServiceError("INVALID_REQUEST", "工作树必须关联项目。");
    if (projectId) {
      const rootsKey = projectRootsKey(this.projects.getProject(projectId));
      const [rootPath, ...additionalRootPaths] = await this.projects.resolveProjectRoots(
        projectId,
        workDirectory,
      );
      if (!rootPath) throw new ApiServiceError("INVALID_REQUEST", "项目目录不可用。");
      return {
        sessionId,
        rootPath,
        additionalRootPaths,
        projectId,
        projectRootsKey: rootsKey,
        workDirectory: workDirectory ? rootPath : null,
      };
    }
    const rootPath = this.defaultSessionWorkspace(sessionId);
    await mkdir(rootPath, { recursive: true, mode: 0o700 });
    return {
      sessionId,
      rootPath,
      additionalRootPaths: [],
      projectId: null,
      projectRootsKey: null,
      workDirectory: null,
    };
  }

  /**
   * Creates Session-scoped built-in tools for one prepared workspace.
   *
   * @param workspace - Resolved local execution root.
   * @param isCommandAllowed - Optional global command-prefix matcher.
   * @param modelName - Optional external model identifier forwarded to web search routing.
   * @param onFileMutation - Records native writes and verified Bash removals, including partial failures.
   * @returns Filesystem and command tools constrained to that root, plus public-web search/reading.
   */
  public createTools(
    workspace: WorkspaceSessionContext,
    isCommandAllowed?: (commands: readonly CommandPrefix[]) => boolean | Promise<boolean>,
    modelName?: string,
    onFileMutation?: NativeFileMutationObserver,
  ): AgentToolSet {
    return {
      ...createCodingTools(
        workspace.rootPath,
        createPiFileToolFactories(workspace.rootPath),
        isCommandAllowed,
        this.sessionCommandOutputDirectory(workspace.sessionId),
        modelName,
        workspace.sessionId,
        onFileMutation,
        workspace.additionalRootPaths,
      ),
      ...createPiDiscoveryTools(workspace.rootPath, workspace.additionalRootPaths),
    };
  }

  /**
   * Removes Session-owned workspace and command output while preserving project roots.
   *
   * @param sessionId - Session whose default workspace may be removed.
   * @param projectId - Project scope; project workspaces are never removed here.
   */
  public async deleteSessionWorkspace(sessionId: string, projectId: string | null): Promise<void> {
    const removals = [
      rm(this.sessionCommandOutputDirectory(sessionId), { recursive: true, force: true }),
    ];
    if (projectId === null) {
      removals.push(rm(this.defaultSessionWorkspace(sessionId), { recursive: true, force: true }));
    }
    await Promise.all(removals);
  }

  private defaultSessionWorkspace(sessionId: string): string {
    return join(this.defaultWorkspaceDirectory, sessionId);
  }

  private sessionCommandOutputDirectory(sessionId: string): string {
    return join(this.commandOutputDirectory, sessionId);
  }
}

/** Captures the entire registered boundary so asynchronous Session binding rejects stale directory lists. */
function projectRootsKey(project: Project): string {
  return JSON.stringify([project.rootPath, ...(project.additionalRootPaths ?? [])]);
}

/** Creates Pi-native directory tools with Meerkat permissions and an offline find backend. */
function createPiDiscoveryTools(
  rootPath: string,
  additionalRoots: readonly string[],
): AgentToolSet {
  const permission = createFilePermission(rootPath, "read", additionalRoots);
  const signals = new AsyncLocalStorage<AbortSignal | null>();
  const findDefinition = createFindToolDefinition(rootPath, {
    operations: createLocalFindOperations(() => signals.getStore() ?? undefined),
  });
  const signalAwareFindDefinition = {
    ...findDefinition,
    execute: (
      ...parameters: Parameters<typeof findDefinition.execute>
    ): ReturnType<typeof findDefinition.execute> => {
      const signal = parameters[2];
      return signals.run(signal ?? null, () => findDefinition.execute(...parameters));
    },
  };
  return {
    ls: createRegisteredToolDefinition(createLsToolDefinition(rootPath), { permission }),
    find: createRegisteredToolDefinition(signalAwareFindDefinition, { permission }),
  };
}
