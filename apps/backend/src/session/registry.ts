import type { AttachmentService } from "../attachment/service.js";
import type { SessionManager } from "@earendil-works/pi-coding-agent";

import type { AgentService } from "../agent/service.js";
import type { CommandPermissionService } from "../permission/command-service.js";
import type { SlashCommandService } from "../slash/service.js";
import type { MeerkatPaths } from "../storage/paths.js";
import type { WorkspaceService } from "../workspace/service.js";
import { SessionBusyError, SessionNotFoundError } from "./errors.js";
import { SessionHost, type SessionHostOptions } from "./host/host.js";
import type { SessionModelRuntime } from "./host/model-runtime.js";
import type { SessionRecord, SessionRepository } from "./repository.js";
import type { TelemetryService } from "../telemetry/service.js";
import type { ImageGenerationRepository } from "../image-generation/repository.js";
import { RuntimeStreamBudget } from "./runtime/runtime-stream-buffer.js";
import type { MeerkatConfigStore } from "../storage/config-store.js";

const IDLE_HOST_TIMEOUT_MS = 2 * 60_000;
const IDLE_HOST_SWEEP_MS = 30_000;
const MAX_IDLE_HOSTS = 2;

export interface SessionRegistryDependencies {
  configStore: MeerkatConfigStore;
  repository: SessionRepository;
  imageRepository: ImageGenerationRepository;
  traces: TelemetryService;
  models: SessionModelRuntime;
  agents: AgentService;
  attachments: AttachmentService;
  workspaces: WorkspaceService;
  commandPermissions: CommandPermissionService;
  slashCommands: SlashCommandService;
  paths: Pick<
    MeerkatPaths,
    "sessionsDirectory" | "piAgentDirectory" | "globalAgentsFile" | "skillsDirectory"
  >;
  sharedSkillsDirectory: string;
}

/** Lazily owns the single in-process Host for each Pi Session. */
export class SessionRegistry {
  private readonly runtimeBudget = new RuntimeStreamBudget();
  private readonly hosts = new Map<string, SessionHost>();
  private readonly changingWorkspaces = new Set<string>();
  private readonly changingProjects = new Set<string>();
  private readonly loading = new Map<string, Promise<SessionHost>>();
  private readonly unloading = new Map<string, Promise<void>>();
  private readonly idleSince = new Map<string, number>();
  private readonly borrowers = new WeakMap<SessionHost, number>();
  private readonly retentionTimer: NodeJS.Timeout;
  private closePromise: Promise<void> | null = null;
  private closed = false;
  private sweeping = false;

  public constructor(private readonly dependencies: SessionRegistryDependencies) {
    this.retentionTimer = setInterval(() => {
      void this.releaseIdleHosts().catch(() => undefined);
    }, IDLE_HOST_SWEEP_MS);
    this.retentionTimer.unref();
  }

  /** Prevents control/delete requests from interleaving with a workspace transition. */
  public assertStable(sessionId: string): void {
    const projectId = this.dependencies.repository.getSession(sessionId)?.projectId;
    if (this.changingWorkspaces.has(sessionId)) throw new SessionBusyError();
    this.assertProjectStable(projectId ?? null);
  }

  /** Rejects new Session bindings to a project while its directories are being changed. */
  public assertProjectStable(projectId: string | null): void {
    if (projectId && this.changingProjects.has(projectId)) throw new SessionBusyError();
  }

  public peek(sessionId: string): SessionHost | null {
    return this.hosts.get(sessionId) ?? null;
  }

  /** Pins a Host through asynchronous preparation that precedes its exclusive execution boundary. */
  public async withHost<T>(
    sessionId: string,
    action: (host: SessionHost) => Promise<T>,
  ): Promise<T> {
    const host = await this.get(sessionId);
    this.borrowers.set(host, (this.borrowers.get(host) ?? 0) + 1);
    try {
      return await action(host);
    } finally {
      this.borrowers.set(host, (this.borrowers.get(host) ?? 1) - 1);
      this.idleSince.delete(sessionId);
    }
  }

  /** 返回内存中有效且仍在运行的会话 ID，不加载文件或创建 Host。 */
  public listActiveSessionIds(): string[] {
    return [...this.hosts.keys()].filter((id) => this.isActive(id));
  }

  /** 只检查已登记且有效的 Host；概览和 HTTP 状态使用相同的忙闲语义。 */
  public isActive(sessionId: string): boolean {
    const host = this.hosts.get(sessionId);
    return Boolean(host && !host.isInvalid && host.isBusy);
  }

  /** Loads and repairs an indexed Session once, sharing concurrent callers. */
  public async get(sessionId: string): Promise<SessionHost> {
    if (this.closed) throw new Error("Session registry is closed.");
    this.assertStable(sessionId);
    const unloading = this.unloading.get(sessionId);
    if (unloading) {
      await unloading;
      return this.get(sessionId);
    }
    this.idleSince.delete(sessionId);
    const existing = this.hosts.get(sessionId);
    if (existing && !existing.isInvalid) {
      if (existing.needsReload && existing.canUnload && !this.borrowers.get(existing)) {
        await this.unload(sessionId);
        return this.get(sessionId);
      }
      const association = existing.describe();
      if (association.projectId) {
        const workspace = await this.dependencies.workspaces.prepare(
          sessionId,
          association.projectId,
          association.workDirectory,
        );
        this.assertStable(sessionId);
        if (this.hosts.get(sessionId) !== existing) return this.get(sessionId);
        if (workspace.rootPath !== existing.executionRoot) {
          if (existing.isBusy) throw new SessionBusyError();
          await this.unload(sessionId);
          return this.get(sessionId);
        }
      }
      return existing;
    }
    const pending = this.loading.get(sessionId);
    if (pending) return pending;
    const loading = existing
      ? this.discard(existing).then(() => this.load(sessionId))
      : this.load(sessionId);
    this.loading.set(sessionId, loading);
    try {
      return await loading;
    } finally {
      this.loading.delete(sessionId);
    }
  }

  /**
   * Holds idle project Hosts while directories are saved, then unloads their old tool permissions.
   * @param projectId - Project whose Sessions must remain idle, including queued messages.
   * @param action - Directory update; failures preserve the loaded Hosts and release all guards.
   * @param additive - Only appends directories; busy Hosts keep their old scope and reload once idle.
   * @returns The persisted update result; throws SessionBusyError for overlapping Session work.
   */
  public async changeProjectWorkspace<T>(
    projectId: string,
    action: () => Promise<T>,
    additive = false,
  ): Promise<T> {
    this.assertProjectStable(projectId);
    const records = this.dependencies.repository
      .listSessions()
      .filter((session) => session.projectId === projectId);
    for (const { sessionId } of records) {
      this.assertStable(sessionId);
      if (this.loading.has(sessionId)) throw new SessionBusyError();
    }
    const loaded = records.flatMap(({ sessionId }) => {
      const host = this.hosts.get(sessionId);
      return host ? [host] : [];
    });
    // 新增目录不收窄权限，忙碌会话本轮沿用旧范围，空闲后再重新加载。
    const deferred = additive
      ? loaded.filter((host) => !host.canUnload || this.borrowers.get(host))
      : [];
    const hosts = loaded.filter((host) => !deferred.includes(host));
    this.changingProjects.add(projectId);
    const protect = async (index: number): Promise<T> => {
      const host = hosts[index];
      if (host) {
        if (host.isInvalid) return protect(index + 1);
        return host.protectWorkspaceChange(() => protect(index + 1));
      }
      const result = await action();
      for (const host of deferred) host.requestReload();
      const disposed = await Promise.allSettled(hosts.map((host) => this.unload(host.sessionId)));
      for (const outcome of disposed) if (outcome.status === "rejected") throw outcome.reason;
      return result;
    };
    try {
      return await protect(0);
    } finally {
      this.changingProjects.delete(projectId);
    }
  }

  /** Blocks new operations while a directory association is validated and rebuilt; reload bypasses this guard. */
  public async changeWorkspace<T>(
    sessionId: string,
    action: (reload: () => Promise<SessionHost>) => Promise<T>,
  ): Promise<T> {
    this.assertStable(sessionId);
    if (this.loading.has(sessionId)) throw new SessionBusyError();
    this.changingWorkspaces.add(sessionId);
    try {
      return await action(() => this.load(sessionId));
    } finally {
      this.changingWorkspaces.delete(sessionId);
    }
  }

  /** Creates a Host around a caller-created Pi SessionManager. */
  public async create(
    manager: SessionManager,
    metadata: SessionRecord,
    options: Pick<SessionHostOptions, "initialModel" | "initialThinkingLevel"> = {},
  ): Promise<SessionHost> {
    if (this.closed) throw new Error("Session registry is closed.");
    this.assertStable(metadata.sessionId);
    if (
      this.hosts.has(metadata.sessionId) ||
      this.loading.has(metadata.sessionId) ||
      this.unloading.has(metadata.sessionId)
    )
      throw new Error("Session Host already exists.");
    const loading = (async () => {
      const host = await SessionHost.create({
        ...this.dependencies,
        runtimeBudget: this.runtimeBudget,
        manager,
        metadata,
        ...options,
      });
      if (this.closed) {
        await host.dispose();
        throw new Error("Session registry is closed.");
      }
      this.hosts.set(metadata.sessionId, host);
      this.dependencies.repository.runtime.changes.overviewChanged(metadata.sessionId);
      return host;
    })();
    this.loading.set(metadata.sessionId, loading);
    try {
      return await loading;
    } finally {
      this.loading.delete(metadata.sessionId);
    }
  }

  /** Disposes one loaded Host so its next access reloads current product metadata. */
  public async unload(sessionId: string): Promise<void> {
    const pending = this.unloading.get(sessionId);
    if (pending) return pending;
    const host = this.hosts.get(sessionId);
    if (!host) return;
    this.hosts.delete(sessionId);
    this.dependencies.repository.runtime.changes.overviewChanged(sessionId);
    this.idleSince.delete(sessionId);
    const unloading = host.dispose().finally(() => this.unloading.delete(sessionId));
    this.unloading.set(sessionId, unloading);
    await unloading;
  }

  /** Removes every key for an invalidated Host and releases its runtime. */
  public async discard(host: SessionHost): Promise<void> {
    const keys = [...this.hosts].filter(([, candidate]) => candidate === host).map(([id]) => id);
    if (keys.length) await Promise.all(keys.map((id) => this.unload(id)));
    else await host.dispose();
  }

  /** Refreshes native MCP configuration across loaded Hosts without persisting runtime state. */
  public async invalidateMcpServer(): Promise<void> {
    for (const [sessionId, host] of [...this.hosts]) {
      try {
        await host.invalidateMcpServer();
      } catch {
        await this.unload(sessionId);
      }
    }
  }

  /** All callers await the same shutdown, including creation and disposal already in flight. */
  public close(): Promise<void> {
    this.closePromise ??= this.closeHosts();
    return this.closePromise;
  }

  private async closeHosts(): Promise<void> {
    this.closed = true;
    clearInterval(this.retentionTimer);
    const hosts = [...this.hosts.values()];
    this.hosts.clear();
    this.idleSince.clear();
    await Promise.allSettled([
      ...hosts.map((host) => host.dispose()),
      ...this.unloading.values(),
      ...this.loading.values(),
    ]);
  }

  private async load(sessionId: string): Promise<SessionHost> {
    await this.unloading.get(sessionId);
    if (this.closed) throw new Error("Session registry is closed.");
    const metadata = this.dependencies.repository.getSession(sessionId);
    if (!metadata) throw new SessionNotFoundError();
    const workspace = await this.dependencies.workspaces.prepare(
      sessionId,
      metadata.projectId,
      metadata.workDirectory,
    );
    const manager = this.dependencies.repository.content.restore(sessionId, workspace.rootPath);
    const host = await SessionHost.create({
      ...this.dependencies,
      runtimeBudget: this.runtimeBudget,
      manager,
      metadata,
    });
    if (this.closed) {
      await host.dispose();
      throw new Error("Session registry is closed.");
    }
    this.hosts.set(sessionId, host);
    this.dependencies.repository.runtime.changes.overviewChanged(sessionId);
    return host;
  }

  /** Evicts only releasable Hosts, rechecking eligibility immediately before each asynchronous disposal. */
  private async releaseIdleHosts(): Promise<void> {
    if (this.closed || this.sweeping) return;
    this.sweeping = true;
    try {
      const now = Date.now();
      const candidates: { id: string; host: SessionHost; since: number }[] = [];
      for (const [id, host] of this.hosts) {
        const projectId = host.isInvalid ? null : host.describe().projectId;
        if (
          this.loading.has(id) ||
          this.changingWorkspaces.has(id) ||
          (projectId !== null && this.changingProjects.has(projectId)) ||
          this.borrowers.get(host) ||
          !host.canUnload
        ) {
          this.idleSince.delete(id);
          continue;
        }
        const since = this.idleSince.get(id) ?? now;
        this.idleSince.set(id, since);
        candidates.push({ id, host, since });
      }
      candidates.sort((left, right) => left.since - right.since);
      let remaining = candidates.length;
      for (const { id, host, since } of candidates) {
        if (this.closed) break;
        // Recently accessed read-only requests get a full sweep interval before capacity eviction.
        if (now - since < IDLE_HOST_SWEEP_MS && !host.needsReload) continue;
        if (!host.needsReload && remaining <= MAX_IDLE_HOSTS && now - since < IDLE_HOST_TIMEOUT_MS)
          continue;
        const projectId = host.isInvalid ? null : host.describe().projectId;
        if (
          this.hosts.get(id) !== host ||
          this.idleSince.get(id) !== since ||
          this.borrowers.get(host) ||
          this.changingWorkspaces.has(id) ||
          (projectId !== null && this.changingProjects.has(projectId)) ||
          !host.canUnload
        )
          continue;
        await this.unload(id);
        remaining -= 1;
      }
    } finally {
      this.sweeping = false;
    }
  }
}
