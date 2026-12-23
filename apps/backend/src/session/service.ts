import { randomUUID } from "node:crypto";

import type { ImageContent } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";

import {
  quotedMessageSummary,
  type CreateSessionRequest,
  type SessionMode,
  type PermissionMode,
  type PiThinkingLevel,
  type QuotedUserMessage,
  type RespondSessionUiRequest,
  type Session,
  type SessionSnapshot,
  type RunAcceptance,
  type UpdateSessionRequest,
} from "@meerkat/protocol";

import type { AttachmentService } from "../attachment/service.js";
import type { AgentService } from "../agent/service.js";
import type { MeerkatPaths } from "../storage/paths.js";
import { scheduleImageTitle } from "../image-generation/title.js";
import { ImageRequestService } from "../image-generation/service.js";
import { attachmentIdsInEntries } from "../attachment/entries.js";
import type { WorkspaceService } from "../workspace/service.js";
import { changeSessionWorkspace } from "./host/workspace-change.js";
import {
  SessionBusyError,
  SessionModelNotFoundError,
  SessionNotFoundError,
  SessionUiRequestExpiredError,
} from "./errors.js";
import { ApiServiceError } from "../server/errors.js";
import { writeSessionMode } from "./planning/planning.js";
import { SessionPlanService } from "./planning/plan-service.js";
import type { SessionModelRuntime } from "./host/model-runtime.js";
import type { SessionRegistry } from "./registry.js";
import { SessionListService, toSession } from "./list-service.js";
import type { SessionRepository } from "./repository.js";
import { nativePageIdentities } from "./history/native-entry-page.js";
import type { TelemetryService } from "../telemetry/service.js";
import { TraceContentReader } from "./telemetry/trace-content.js";
import { SessionRuntimeService } from "./runtime/runtime-service.js";
import { SqliteImageRequestProjection } from "../image-generation/sqlite-request-projection.js";
import { SessionTitleRecovery } from "./host/title-recovery.js";
import { SessionTaskService } from "./tasks/task-service.js";

/** Coordinates Pi Session API use cases and product-owned control data. */
export class SessionService {
  private readonly titles: SessionTitleRecovery;
  public readonly list: SessionListService;
  public readonly images: ImageRequestService;
  public readonly plans: SessionPlanService;
  public readonly runtime: SessionRuntimeService;
  public readonly tasks: SessionTaskService;

  public constructor(
    private readonly repository: SessionRepository,
    private readonly registry: SessionRegistry,
    private readonly models: SessionModelRuntime,
    private readonly agents: AgentService,
    private readonly workspaces: WorkspaceService,
    private readonly attachments: AttachmentService,
    private readonly traces: TelemetryService,
    private readonly paths: Pick<MeerkatPaths, "sessionsDirectory">,
  ) {
    this.titles = new SessionTitleRecovery(repository, registry, models);
    this.list = new SessionListService(repository, registry);
    this.runtime = new SessionRuntimeService(
      repository,
      registry,
      traces,
      attachments,
      (sessionId) => this.titles.recoverOnStream(sessionId),
    );
    this.plans = new SessionPlanService(registry, paths.sessionsDirectory, repository);
    this.tasks = new SessionTaskService(repository);
    this.images = new ImageRequestService(
      registry,
      models,
      attachments,
      (host, message) => scheduleImageTitle(models, registry, host, message),
      repository,
    );
  }

  /**
   * Saves directories only while the project Sessions are idle, then reloads tools on next access.
   * @param projectId - Project whose execution boundary will change.
   * @param update - Validated directory persistence action.
   * @param additive - Only appends directories; running Sessions pick them up after their current work.
   * @returns The update result; rejects active or queued Session work with a user-facing error.
   */
  public async changeProjectWorkspace<T>(
    projectId: string,
    update: () => Promise<T>,
    additive = false,
  ): Promise<T> {
    try {
      return await this.registry.changeProjectWorkspace(projectId, update, additive);
    } catch (error) {
      if (error instanceof SessionBusyError)
        throw new ApiServiceError(
          "INVALID_REQUEST",
          "项目内有会话正在运行或有待发送消息，请结束后再保存。",
        );
      throw error;
    }
  }

  /** Loads requested trace content from Pi instead of storing a second copy in SQLite. */
  public async traceContent(sessionId: string, traceId: string, spanId: string) {
    const metadata = this.repository.getSession(sessionId);
    const reference = await this.traces.getContentReference(sessionId, traceId, spanId);
    if (!metadata || !reference) throw new SessionNotFoundError();
    return new TraceContentReader(this.repository.runtime, sessionId).content(reference);
  }

  public async getSession(sessionId: string): Promise<SessionSnapshot> {
    return this.registry.withHost(sessionId, async (host) => {
      this.titles.scheduleMissingRecovery(host);
      const performance = await this.traces.getSessionPerformance(sessionId);
      return { ...host.snapshot(), performance };
    });
  }

  /**
   * 新建聊天会话；未显式选择思考等级时采用所选模型的默认值。
   * @param request - 模型、工作目录和可选会话级思考等级。
   * @returns Pi 保存了初始选择的会话；模型不可用时抛出 SessionModelNotFoundError。
   */
  public async createSession(request: CreateSessionRequest): Promise<Session> {
    const selection = await this.models.resolve(request.providerId, request.modelId);
    if (!selection) throw new SessionModelNotFoundError();
    const thinkingLevel = request.thinkingLevel ?? selection.defaultThinkingLevel;
    const agent = request.agentId
      ? this.agents.getAgent(request.agentId)
      : this.agents.getDefaultAgent();

    const sessionId = randomUUID();
    const projectId = request.projectId ?? null;
    const workspace = await this.workspaces.prepare(sessionId, projectId, request.workDirectory);
    const manager = SessionManager.inMemory(workspace.rootPath, {
      id: sessionId,
    });
    if (request.mode) writeSessionMode(manager, request.mode);
    this.agents.getAgent(agent.id);
    this.registry.assertProjectStable(projectId);
    this.workspaces.requireWorkspace(workspace);
    const metadata = this.repository.createSession({
      sessionId,
      manager,
      title: null,
      projectId,
      sortOrder: this.repository.nextSortOrder(projectId),
      workDirectory: workspace.workDirectory,
      agentId: agent.id,
      permissionMode: request.permissionMode ?? "auto-approve",
    });
    try {
      const host = await this.registry.create(manager, metadata, {
        initialModel: selection.model,
        ...(thinkingLevel !== undefined ? { initialThinkingLevel: thinkingLevel } : {}),
      });
      const entries = manager.getEntries();
      if (
        !entries.some((entry) => entry.type === "model_change") ||
        !entries.some((entry) => entry.type === "thinking_level_change")
      ) {
        throw new Error("Pi did not persist the initial model and thinking Entries.");
      }
      return host.describe();
    } catch (error) {
      await this.registry.unload(sessionId).catch(() => undefined);
      this.repository.deleteSession(sessionId);
      await this.workspaces.deleteSessionWorkspace(sessionId, projectId).catch(() => undefined);
      throw error;
    }
  }

  /** 更新指定会话控件并返回完整描述；置顶及归档仅修改元数据，不加载或中断会话。 */
  public async updateSession(sessionId: string, request: UpdateSessionRequest): Promise<Session> {
    this.registry.assertStable(sessionId);
    if (Object.keys(request).every((key) => key === "archived" || key === "pinned")) {
      const metadata = this.repository.updateSession(sessionId, {
        ...(request.pinned !== undefined ? { pinned: request.pinned } : {}),
        ...(request.archived !== undefined ? { archived: request.archived } : {}),
      });
      const host = this.registry.peek(sessionId);
      host?.updateMetadata(metadata);
      return host ? host.describe() : toSession(metadata);
    }
    const rebuildHost = request.agentId !== undefined;
    if (request.projectId !== undefined || request.workDirectory !== undefined) {
      return changeSessionWorkspace(
        sessionId,
        request,
        this.registry,
        this.repository,
        this.workspaces,
        this.agents,
      );
    }
    const host =
      this.registry.peek(sessionId) ?? (rebuildHost ? await this.registry.get(sessionId) : null);
    if (rebuildHost && host?.isBusy) throw new SessionBusyError();
    if (request.agentId) this.agents.getAgent(request.agentId);
    const metadata = this.repository.updateSession(sessionId, {
      ...(request.agentId !== undefined ? { agentId: request.agentId } : {}),
      ...(request.permissionMode !== undefined ? { permissionMode: request.permissionMode } : {}),
      ...(request.sortOrder !== undefined ? { sortOrder: request.sortOrder } : {}),
      ...(request.pinned !== undefined ? { pinned: request.pinned } : {}),
      ...(request.archived !== undefined ? { archived: request.archived } : {}),
    });
    host?.updateMetadata(metadata);
    if (rebuildHost) {
      await this.registry.unload(sessionId);
      return (await this.registry.get(sessionId)).describe();
    }
    return host ? host.describe() : (await this.registry.get(sessionId)).describe();
  }

  /** Appends the display name through Pi and commits its Entry to SQLite. */
  public async setName(sessionId: string, name: string): Promise<void> {
    await (await this.registry.get(sessionId)).setName(name);
  }

  /** Clears any automatic title generation failure associated with the loaded Session. */
  public async clearTitleError(sessionId: string): Promise<void> {
    const host = this.registry.peek(sessionId);
    if (host) {
      host.clearTitleError();
    }
  }

  /** Deletes Session data while retaining project/worktree files; exclusive with directory rebinding. */
  public async deleteSession(sessionId: string): Promise<void> {
    await this.registry.changeWorkspace(sessionId, async () => {
      const metadata = this.repository.getSession(sessionId);
      if (!metadata) throw new SessionNotFoundError();
      await this.registry.unload(sessionId);
      await Promise.all([
        this.workspaces.deleteSessionWorkspace(sessionId, metadata.projectId),
        this.plans.delete(sessionId),
      ]);
      this.repository.deleteSession(sessionId);
    });
  }

  /**
   * 删除项目下的全部会话（含已归档），供删除项目前调用；逐条复用单会话删除流程。
   * @param projectId - 目标项目 ID；不存在或无会话时直接返回。
   * @throws 任一会话删除失败时中止并抛出，已删除的会话不会恢复。
   */
  public async deleteProjectSessions(projectId: string): Promise<void> {
    const records = this.repository
      .listSessions()
      .filter((session) => session.projectId === projectId);
    for (const { sessionId } of records) {
      try {
        await this.deleteSession(sessionId);
      } catch (error) {
        if (error instanceof SessionNotFoundError) continue;
        throw error;
      }
    }
  }

  /** Reads a bounded append-order page; browsing does not create a live Pi runtime. */
  public async entries(sessionId: string, since?: string, limit = 100) {
    return this.repository.runtime.entryPage(sessionId, since, limit);
  }

  /** Reads a bounded page from a pinned branch without altering the active leaf. */
  public async history(sessionId: string, before?: string, leafId?: string) {
    return this.repository.runtime.readView(() => {
      const metadata = this.repository.getSession(sessionId);
      if (!metadata) throw new SessionNotFoundError();
      const page = this.repository.runtime.history.page(sessionId, before, leafId);
      const identities = nativePageIdentities(page);
      const host = this.registry.peek(sessionId);
      const imageRequests =
        host && !host.isInvalid
          ? host.imageRequests.project(identities, undefined, false)
          : new SqliteImageRequestProjection(
              this.repository.runtime,
              sessionId,
              this.repository.runtime.latestEntryId(sessionId),
              this.attachments,
            ).project(identities);
      return { ...page, imageRequests };
    });
  }

  public async tree(sessionId: string) {
    return (await this.registry.get(sessionId)).tree();
  }

  public async prompt(
    sessionId: string,
    message: string,
    attachmentIds: readonly string[] = [],
    quoted?: QuotedUserMessage,
  ): Promise<RunAcceptance> {
    return this.registry.withHost(sessionId, async (host) => {
      if (host.isBusy) throw new SessionBusyError();
      if (message.trim() === "/plan" && attachmentIds.length === 0 && !quoted) {
        await host.workflow.setMode("plan");
        return { disposition: "handled", run: null };
      }
      const loaded = await Promise.all(
        attachmentIds.map((id) => this.attachments.loadInputAttachment(id, sessionId)),
      );
      const images: ImageContent[] = loaded.map((attachment) => ({
        type: "image",
        data: attachment.data.toString("base64"),
        mimeType: attachment.mediaType,
      }));
      this.attachments.adoptUploads(sessionId, attachmentIds);
      const acceptance = await host.prompt(message, images, undefined, quoted, attachmentIds);
      if (acceptance.disposition === "accepted") {
        this.titles.scheduleForAcceptedPrompt(
          host,
          quoted ? quotedMessageSummary(quoted) || message : message,
        );
      }
      return acceptance;
    });
  }

  /** Replaces the latest user message on the active branch and starts a new Pi response. */
  public async replaceMessage(
    sessionId: string,
    entryId: string,
    message: string,
    quoted?: QuotedUserMessage,
  ): Promise<RunAcceptance> {
    return this.registry.withHost(sessionId, async (host) => {
      this.titles.resetAttempt(sessionId);
      const acceptance = await host.replaceLastUserMessage(entryId, message, undefined, quoted);
      if (acceptance.disposition === "accepted") {
        this.titles.scheduleForAcceptedPrompt(
          host,
          quoted ? quotedMessageSummary(quoted) || message : message,
        );
      }
      return acceptance;
    });
  }

  public async steer(
    sessionId: string,
    message: string,
    attachmentIds: readonly string[] = [],
    quoted?: QuotedUserMessage,
  ): Promise<RunAcceptance> {
    const images = await this.loadImages(attachmentIds, sessionId);
    this.attachments.adoptUploads(sessionId, attachmentIds);
    return await (
      await this.registry.get(sessionId)
    ).queueMessage("steer", message, images, quoted, attachmentIds);
  }

  public async followUp(
    sessionId: string,
    message: string,
    attachmentIds: readonly string[] = [],
    quoted?: QuotedUserMessage,
  ): Promise<RunAcceptance> {
    const images = await this.loadImages(attachmentIds, sessionId);
    this.attachments.adoptUploads(sessionId, attachmentIds);
    return await (
      await this.registry.get(sessionId)
    ).queueMessage("follow-up", message, images, quoted, attachmentIds);
  }

  /** 在已加载的会话中撤回待发消息。目标已离开队列时幂等返回，会话不存在时抛错。 */
  public deleteQueuedMessage(sessionId: string, messageId: string): void {
    if (!this.repository.getSession(sessionId)) throw new SessionNotFoundError();
    this.registry.assertStable(sessionId);
    this.registry.peek(sessionId)?.deleteQueuedMessage(messageId);
  }

  public async abort(sessionId: string): Promise<void> {
    await (await this.registry.get(sessionId)).abort();
  }

  /** 校验最新目标并等待隐藏标记追加成功；执行结果继续由 SSE 发布。 */
  public async continueResponse(sessionId: string, entryId: string) {
    return (await this.registry.get(sessionId)).workflow.continueResponse(entryId);
  }

  public async compact(sessionId: string, customInstructions?: string): Promise<void> {
    await (await this.registry.get(sessionId)).compact(customInstructions);
  }

  public async fork(
    sessionId: string,
    entryId: string,
    position: "before" | "at",
  ): Promise<{ session: Session; selectedText?: string }> {
    const previous = this.repository.getSession(sessionId);
    if (!previous) throw new SessionNotFoundError();
    const host = await this.registry.get(sessionId);
    const forked = await host.workflow.fork(entryId, position);
    const forkId = forked.manager.getSessionId();
    const header = forked.manager.getHeader();
    try {
      const metadata = this.repository.createSession({
        sessionId: forkId,
        manager: forked.manager,
        title: host.describe().name,
        projectId: previous.projectId,
        sortOrder: this.repository.nextSortOrder(previous.projectId),
        workDirectory: previous.workDirectory,
        agentId: this.agents.listAgents().some(({ id }) => id === previous.agentId)
          ? previous.agentId
          : this.agents.getDefaultAgent().id,
        permissionMode: previous.permissionMode,
        forkSource: { sessionId, entryId },
        ...(header ? { createdAt: new Date(header.timestamp) } : {}),
      });
      this.attachments.copySessionFiles(
        sessionId,
        forkId,
        attachmentIdsInEntries(forked.manager.getEntries()),
      );
      const nextHost = await this.registry.create(forked.manager, metadata);
      return {
        session: nextHost.describe(),
        ...(forked.selectedText !== undefined ? { selectedText: forked.selectedText } : {}),
      };
    } catch (error) {
      await this.registry.unload(forkId).catch(() => undefined);
      if (this.repository.getSession(forkId)) this.repository.deleteSession(forkId);
      await this.plans.delete(forkId).catch(() => undefined);
      throw error;
    }
  }

  public async setLabel(sessionId: string, targetId: string, label: string | null): Promise<void> {
    await (await this.registry.get(sessionId)).setLabel(targetId, label ?? undefined);
  }

  public async setModel(sessionId: string, providerId: string, modelId: string): Promise<void> {
    await (await this.registry.get(sessionId)).setModel(providerId, modelId);
  }

  public async setThinkingLevel(sessionId: string, level: PiThinkingLevel): Promise<void> {
    await (await this.registry.get(sessionId)).setThinkingLevel(level);
  }

  /** 切换当前分支的工作模式，不改动 SQLite 元数据或 permissionMode。 */
  public async setMode(sessionId: string, mode: SessionMode): Promise<void> {
    await (await this.registry.get(sessionId)).workflow.setMode(mode);
  }

  public async respondToUi(
    sessionId: string,
    requestId: string,
    response: RespondSessionUiRequest,
  ): Promise<void> {
    const host = this.registry.peek(sessionId);
    if (!host) throw new SessionUiRequestExpiredError();
    host.authorization.respondToUi(requestId, response);
  }

  /** Projects user input previews from Pi entries when listing traces; trace storage keeps only references. */
  public async listTraces(sessionId: string, cursor?: string) {
    const metadata = this.repository.getSession(sessionId);
    if (!metadata) throw new SessionNotFoundError();
    const page = await this.traces.listSessionTraces(sessionId, cursor);
    if (page.traces.length === 0) return page;
    const reader = new TraceContentReader(this.repository.runtime, sessionId);
    return {
      ...page,
      traces: page.traces.map((trace) => {
        const userInputPreview = reader.userInputPreview(trace);
        return userInputPreview ? { ...trace, userInputPreview } : trace;
      }),
    };
  }

  /** 返回当前会话关联 Trace 的步骤页；观察缺失不推断业务终态。 */
  public async tracePage(sessionId: string, traceId: string, cursor?: string) {
    if (!this.repository.getSession(sessionId)) throw new SessionNotFoundError();
    const trace = await this.traces.getSessionTrace(sessionId, traceId, cursor);
    if (!trace) throw new SessionNotFoundError();
    return { trace };
  }

  public async close(): Promise<void> {
    await this.registry.close();
  }

  private async loadImages(
    attachmentIds: readonly string[],
    sessionId: string,
  ): Promise<ImageContent[]> {
    const loaded = await Promise.all(
      attachmentIds.map((id) => this.attachments.loadInputAttachment(id, sessionId)),
    );
    return loaded.map((attachment) => ({
      type: "image",
      data: attachment.data.toString("base64"),
      mimeType: attachment.mediaType,
    }));
  }
}

export type { PermissionMode };
