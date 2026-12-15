import type { ImageContent } from "@earendil-works/pi-ai";
import {
  createAgentSessionRuntime,
  type AgentSession,
  type AgentSessionEvent,
  type AgentSessionRuntime,
  type CreateAgentSessionRuntimeFactory,
  type SessionManager,
} from "@earendil-works/pi-coding-agent";

import type {
  QuotedUserMessage,
  ImageAcceptance,
  Session,
  SessionSnapshot,
  RunAcceptance,
} from "@meerkat/protocol";

import { SessionBusyError } from "../errors.js";
import type { SessionHostOptions } from "./host-types.js";
import { SessionHostInputs } from "./host-input.js";
import type { SessionRecord } from "../repository.js";
import type { SessionStreamHub } from "../stream/stream-hub.js";
import { createHostStream } from "./host-stream.js";
import { SessionHostContent } from "./host-content.js";
import { reconcileHostMetadata, describeSession, restoreHostLeaf } from "./host-metadata.js";
import { SessionUiBridge } from "./ui-bridge.js";
import { UserEntryBindings } from "./user-entry-bindings.js";
import { UserQuoteBindings } from "./user-quote-bindings.js";
import { clearTitleGenerationError, setSessionTitle } from "./title-state.js";
import { installContinuationProjection } from "../history/continuation.js";
import { installOperationPolicy } from "../execution/operation-policy.js";
import { HostOperation, recordHostFailure } from "./host-operation.js";
import { createHostRuntime } from "./host-runtime.js";
import { SessionWorkflowActions } from "./workflow-actions.js";
import type { ImagePromptInput } from "../../image-generation/prompt.js";
import {
  acceptHostEvent,
  observeCommittedToolState,
  publishHostExtensionError,
  reconcileHostMode,
} from "./host-events.js";
import { SessionHostProjection } from "./host-snapshot.js";
import { HostAuthorization } from "./authorization-context.js";
import type { SessionRunLifecycle } from "../execution/run-lifecycle.js";
import { sessionTree } from "../history/session-history.js";
import { rebuildSessionRuntime, type RuntimeRebuildState } from "./runtime-rebuild.js";

export type { SessionHostOptions } from "./host-types.js";

/** Owns one loaded Pi AgentSession and its Backend-only transport/control resources. */
export class SessionHost {
  /** Host-owned live Run controls and preview tail; durable subscriptions use the shared repository. */
  public readonly runs: SessionRunLifecycle;
  private runtime!: AgentSessionRuntime;
  private readonly content: SessionHostContent;
  /** Read-only product projections backed by the Host's captured append indexes. */
  public readonly projection: SessionHostProjection;
  private session!: AgentSession;
  private metadata: SessionRecord;
  private readonly operation: HostOperation;
  private readonly inputs: SessionHostInputs;
  /** 用户触发的模式切换与续写操作，共用当前 Host 互斥。 */
  public readonly workflow: SessionWorkflowActions;
  private unsubscribe: (() => void) | null = null;
  private readonly approvedToolCalls = new Set<string>();
  private readonly stream: SessionStreamHub;
  private readonly ui: SessionUiBridge;
  private readonly runtimeState: RuntimeRebuildState = { requested: false, pending: false };
  private readonly userEntryBindings = new UserEntryBindings();
  private readonly userQuoteBindings = new UserQuoteBindings((message) =>
    this.runs.inputs.takeQueuedQuote(message),
  );
  private windowReloadRequested = false;
  private workspaceReloadRequested = false;
  private bindingCleanups: (() => void)[] = [];
  private appendAccepted:
    ((entry: ReturnType<SessionManager["getEntries"]>[number]) => void) | null = null;
  private invalidError: Error | null = null;
  private disposePromise: Promise<void> | null = null;
  /** Live approval routing and permit invalidation, scoped to this Host's lifetime. */
  public readonly authorization: HostAuthorization;

  private constructor(private readonly options: SessionHostOptions) {
    this.stream = createHostStream(options, () => this.runs);
    this.content = new SessionHostContent(
      options.imageRepository,
      options.repository,
      options.attachments,
      {
        manager: options.manager,
        budget: options.runtimeBudget,
        failure: (error, stage) =>
          recordHostFailure(error, stage, this.operation, () => this.invalidate()),
      },
    );
    this.runs = this.content.runs;
    this.projection = new SessionHostProjection(
      () => ({
        session: this.session,
        description: this.describe(),
        ui: this.ui.getPendingRequest(),
        images: this.content.images,
        busy: this.isBusy,
        responding: this.operation.response !== null,
        runs: this.runs,
      }),
      () => options.repository.runtime.history.page(options.metadata.sessionId),
      options.repository.runtime,
    );
    this.metadata = options.metadata;
    this.runtimeState.model = options.initialModel;
    this.runtimeState.thinkingLevel = options.initialThinkingLevel;
    this.ui = new SessionUiBridge(
      (request) => this.stream.publish(request),
      () => this.reconcile(),
    );
    this.operation = new HostOperation({
      runs: this.runs,
      session: () => this.session,
      traces: options.traces,
      invalidError: () => this.invalidError,
      recoverTools: () => this.recoverTools(),
      onBusyChange: this.notifyOverview,
      onSettled: (reconcile, wasResponse, aborted) => {
        // 尚未产生新记录的回退不持久化；已有提交则始终以数据库尾部为准。
        restoreHostLeaf(this.session, options.repository.runtime.latestEntryId(this.sessionId));
        if (wasResponse)
          this.content.settleResponse(() =>
            this.stream.publishAgentEvent({ type: "agent_settled", aborted }),
          );
        if (reconcile) this.reconcile();
      },
    });
    this.inputs = new SessionHostInputs({
      session: () => this.session,
      operation: this.operation,
      content: this.content,
      host: options,
      entries: this.userEntryBindings,
      quotes: this.userQuoteBindings,
      agentId: () => this.metadata.agentId,
      blocked: () =>
        this.operation.workspaceChangePending ||
        this.runtimeState.pending ||
        this.disposePromise !== null,
      needsRebuild: () => this.runtimeState.requested,
      rebuild: () => this.rebuildRuntime(),
      replaceRuntime: (manager) => this.rebuildRuntime(manager),
      observe: (listener) => {
        this.appendAccepted = listener;
      },
    });
    this.workflow = new SessionWorkflowActions({
      runHandle: () => this.runs.handle(),
      sessionsDirectory: options.paths.sessionsDirectory,
      operation: this.operation,
      session: () => this.session,
      rebuild: () => this.rebuildRuntime(),
      recoverTools: () => this.recoverTools(),
      observe: (listener) => {
        this.appendAccepted = listener;
      },
    });
    this.authorization = new HostAuthorization({
      configStore: options.configStore,
      agentId: () => this.metadata.agentId,
      tools: this.content.runs.tools,
      ui: this.ui,
      approved: this.approvedToolCalls,
      isInvalid: () => this.isInvalid,
      changed: () => {
        this.runtimeState.requested = true;
      },
      failed: (message) => this.invalidate(message),
    });
  }

  /** Binds durable append capture before recovery and Pi runtime initialization. */
  public static async create(options: SessionHostOptions): Promise<SessionHost> {
    const host = new SessionHost(options);
    try {
      host.bindAttachmentStorage(options.manager);
      host.content.recoverInitial();
      await host.initialize(options.manager);
      return host;
    } catch (error) {
      host.authorization.dispose();
      await host.runtime?.dispose().catch(() => undefined);
      host.content.dispose();
      throw error;
    }
  }

  public get sessionId(): string {
    return this.session.sessionId;
  }

  /** Current Pi execution root; used to invalidate idle Hosts after a project is re-associated. */
  public get executionRoot(): string {
    return this.session.sessionManager.getCwd();
  }

  /**
   * Holds an idle Host through a directory update; active or queued work throws SessionBusyError.
   * @param action - Runs with new prompts, queue additions and mutations blocked.
   * @returns The action result; releases the guard even if saving fails.
   */
  public async protectWorkspaceChange<T>(action: () => Promise<T>): Promise<T> {
    const state = this.snapshot();
    if (this.isBusy || state.steering.length || state.followUp.length) throw new SessionBusyError();
    return this.operation.protectWorkspaceChange(action);
  }

  public get isBusy(): boolean {
    return this.runtimeState.pending || this.operation.isBusy;
  }

  /** A committed compaction or project directory addition releases the old Host after owned work drains. */
  public get needsReload(): boolean {
    return this.windowReloadRequested || this.workspaceReloadRequested;
  }

  /** Marks a busy Host whose project gained directories; Registry reloads it once unloadable. */
  public requestReload(): void {
    this.workspaceReloadRequested = true;
  }

  /** Only idle, unsubscribed Hosts can be discarded; invalid Hosts may release unsaved provisional data. */
  public get canUnload(): boolean {
    return (
      !this.isBusy &&
      this.disposePromise === null &&
      !this.ui.hasPendingRequests &&
      (this.isInvalid || !this.content.runs.hasPendingWork) &&
      !this.session.agent.hasQueuedMessages()
    );
  }

  /** 追加失败后的内存索引不再可信，Registry 必须从 SQLite 重新加载。 */
  public get isInvalid(): boolean {
    return this.invalidError !== null;
  }

  /** Returns product metadata combined with Pi's current Session state. */
  public describe(): Session {
    return describeSession(this.session, this.metadata);
  }

  /** Captures the Pi state used as the first frame of every SSE subscription. */
  public snapshot(): SessionSnapshot {
    if (this.invalidError) throw this.invalidError;
    return this.projection.snapshot();
  }

  /** 当前会话的图片请求控制与定点读取入口；访问本身不启动模型工作。 */
  public get imageRequests() {
    return this.content.images;
  }

  /** Starts an exclusive image reception at the intent/user append boundary. */
  public promptImage(input: ImagePromptInput): Promise<ImageAcceptance> {
    if (this.operation.workspaceChangePending || this.runtimeState.pending || this.disposePromise)
      throw new SessionBusyError();
    return this.content.promptImage(this.session, this.operation, input, {
      isInvalid: () => this.isInvalid,
      invalidate: () => this.invalidate(),
      reconcile: () => this.reconcile(),
    });
  }

  /** 只读返回 Entry 树；当前位置取已提交尾部，不暴露编辑准备中的临时位置。 */
  public tree(): { tree: ReturnType<SessionManager["getTree"]>; leafId: string | null } {
    return {
      tree: sessionTree(this.session.sessionManager),
      leafId: this.options.repository.runtime.latestEntryId(this.sessionId),
    };
  }

  /** Starts a prompt and resolves once Pi accepts it; execution continues in this Host. */
  public prompt(
    text: string,
    images: ImageContent[] = [],
    onSettled: () => void | Promise<void> = () => undefined,
    quoted?: QuotedUserMessage,
    attachmentIds: readonly string[] = [],
  ): Promise<RunAcceptance> {
    return this.inputs.prompt(text, images, onSettled, undefined, quoted, attachmentIds);
  }

  /**
   * Replaces the latest user Entry, preserving images and rejecting stale/busy targets.
   * @param entryId - Latest user Entry to replace; `text` is the new Pi prompt.
   * @param onSettled - Called after the response; `quoted` is optional display metadata.
   * @returns Resolves on Pi acceptance; throws for invalid targets or failed preflight.
   */
  public async replaceLastUserMessage(
    entryId: string,
    text: string,
    onSettled: () => void | Promise<void> = () => undefined,
    quoted?: QuotedUserMessage,
  ): Promise<RunAcceptance> {
    if (this.isBusy) throw new SessionBusyError();
    return this.inputs.replace(entryId, text, onSettled, quoted);
  }

  /** Queues an input in the selected Pi queue with its attachments and optional quote. */
  public queueMessage(
    mode: "steer" | "follow-up",
    text: string,
    images: ImageContent[],
    quoted: QuotedUserMessage | undefined,
    attachmentIds: readonly string[],
    onAppended?: (entryId: string) => void,
  ): Promise<RunAcceptance> {
    return this.inputs.queue(mode, text, images, quoted, attachmentIds, onAppended);
  }

  /** 按队列 ID 撤回仍在等待的消息，重复请求或已送出的消息直接返回。 */
  public deleteQueuedMessage(messageId: string): void {
    if (this.isInvalid || this.disposePromise) return;
    this.runs.inputs.queueFor(this.session.agent)?.cancel(messageId);
  }

  /** 停止当前操作并等待 Pi settle 和停止记录持久化；空闲时不追溯旧回复。 */
  public abort(): Promise<void> {
    const cancelled = this.operation.abort();
    this.content.images.stopActive();
    this.ui.cancelPending();
    this.userEntryBindings.cancelAll();
    this.userQuoteBindings.cancelAll();
    return cancelled;
  }

  public async compact(customInstructions?: string): Promise<void> {
    await this.operation.run(
      "compact",
      this.options.models.withModel(this.session, () => this.session.compact(customInstructions)),
    );
  }

  public async setName(name: string, titleGenerationError: string | null = null): Promise<void> {
    await this.operation.run("mutation", async () => {
      setSessionTitle(this.session, name, titleGenerationError);
    });
  }

  /** Writes an automatic title during an active prompt, preserving any existing name. */
  public setTitle(name: string, error: string | null, expected: string | null = null): boolean {
    if (this.isInvalid || this.disposePromise) return false;
    return setSessionTitle(this.session, name, error, expected);
  }

  /** Clears any automatic title generation failure and notifies subscribers of the state change. */
  public clearTitleError(): void {
    clearTitleGenerationError(this.session);
    this.reconcile();
  }

  public async setLabel(targetId: string, label: string | undefined): Promise<void> {
    await this.operation.run("mutation", async () => {
      this.session.sessionManager.appendLabelChange(targetId, label);
    });
  }

  public async setModel(providerId: string, modelId: string): Promise<void> {
    await this.operation.run("mutation", () =>
      this.options.models.selectModel(this.session, providerId, modelId),
    );
  }

  /** Sets the requested level through Pi, which clamps and persists the actual supported level. */
  public async setThinkingLevel(level: Session["thinkingLevel"]): Promise<void> {
    await this.operation.run("mutation", () =>
      this.options.models.setThinking(this.session, level),
    );
  }

  /** Applies mutable product metadata without creating Pi content fields. */
  public updateMetadata(metadata: SessionRecord): void {
    this.authorization.updateMetadata(this.metadata, metadata);
    this.metadata = metadata;
  }

  /** Reconciles Pi Entries after an external index mutation such as fork. */
  public reconcileMetadata(): void {
    this.content.attachments.reconcileFiles();
    this.reconcile();
  }

  /** Refreshes the native MCP runtime after configuration changes, once active work reaches idle. */
  public async invalidateMcpServer(): Promise<void> {
    this.authorization.invalidate();
    if (this.isBusy) return;
    await this.operation.run("mutation", () => this.rebuildRuntime(), false);
  }

  /** Aborts active work and releases Pi, MCP and stream resources. */
  public dispose(): Promise<void> {
    this.disposePromise ??= this.disposeHost();
    return this.disposePromise;
  }

  private async disposeHost(): Promise<void> {
    this.authorization.dispose();
    this.ui.cancelPending();
    if (!this.isInvalid && !this.session.isIdle) await this.session.abort();
    await this.operation.response?.done.catch(() => undefined);
    await this.runtime.dispose().finally(() => {
      this.invalidError ??= new Error("Session disposed; reload the Session.");
      this.detachSession();
      this.content.dispose();
    });
  }

  private bindAttachmentStorage(manager: SessionManager): void {
    this.content.bind(
      manager,
      (entry) => {
        if (this.isInvalid || this.session?.sessionManager !== manager) return;
        if (entry.type === "compaction") this.windowReloadRequested = true;
        this.userEntryBindings.committed(entry);
        this.stream.publishEntry(entry);
        this.operation.response?.appended(entry);
        this.operation.appended(entry);
        this.appendAccepted?.(entry);
        this.userQuoteBindings.accept(entry, manager);
        // 模型 Span 已在追加边界结束，立即发布状态以补发本次性能统计。
        if (
          (entry.type === "message" && entry.message.role === "assistant") ||
          (entry.type === "custom" && entry.customType === "custom.task_group.state")
        )
          this.reconcile();
        reconcileHostMode(entry, () => this.reconcile());
      },
      (error) =>
        recordHostFailure(error, "entry_persistence", this.operation, () => this.invalidate()),
    );
  }

  private async initialize(manager: SessionManager, publish = true): Promise<void> {
    this.runtime = await createAgentSessionRuntime((input) => this.createRuntime(input), {
      cwd: manager.getCwd(),
      agentDir: this.options.paths.piAgentDirectory,
      sessionManager: manager,
    });
    this.runtime.setBeforeSessionInvalidate(() => {
      this.detachSession();
    });
    this.runtime.setRebindSession(async (session) => this.attachSession(session));
    await this.attachSession(this.runtime.session);
    if (publish) this.reconcile();
  }

  private async createRuntime(
    input: Parameters<CreateAgentSessionRuntimeFactory>[0],
  ): ReturnType<CreateAgentSessionRuntimeFactory> {
    const manager = input.sessionManager;
    if (manager.getSessionId() !== this.metadata.sessionId)
      throw new Error("Pi runtime cannot replace the Session owned by this Host.");
    this.options.manager = manager;
    this.bindAttachmentStorage(manager);
    const created = await createHostRuntime(input, {
      assertAuthorizationContext: this.authorization.capture(),
      tools: this.content.runs.tools,
      tasks: this.content.tasks,
      bindInputs: (agent) => this.content.runs.bind(agent),
      queuedInputText: (message) => this.content.runs.inputs.queuedTextFor(message),
      host: this.options,
      metadata: this.metadata,
      model: this.runtimeState.model,
      thinkingLevel: this.runtimeState.thinkingLevel,
      approvedToolCalls: this.approvedToolCalls,
      attachments: this.content.attachments,
      imageRequests: this.content.images,
      ui: this.ui,
      onPermissionContext: (context) => {
        this.authorization.bind(context);
      },
      onExtensionError: (error) => publishHostExtensionError(error, this.stream, this.operation),
    });
    this.runtimeState.model = undefined;
    this.runtimeState.thinkingLevel = undefined;
    return created;
  }

  private async attachSession(session: AgentSession): Promise<void> {
    this.session = session;
    this.bindingCleanups.push(
      this.runs.inputs.observeQueue(session, (readQueue) => {
        if (!this.isInvalid) this.stream.publishQueue(readQueue);
      }),
      this.operation.observeModelCalls(),
      observeCommittedToolState(
        this.content.runs,
        () => this.stream.publishState(() => this.projection.state()),
        () => this.isInvalid,
        (error) =>
          recordHostFailure(error, "tool_execution", this.operation, () => this.invalidate()),
      ),
      installOperationPolicy(
        session,
        this.options.configStore,
        () => this.operation.kind === "continue",
        () => this.isInvalid,
      ),
      installContinuationProjection(session),
      session.agent.subscribe((event) => {
        if (this.isInvalid) throw this.invalidError;
        if (event.type === "agent_end") this.recoverTools();
      }),
    );
    this.unsubscribe = session.subscribe((event) => this.acceptEvent(event));
  }

  private detachSession(): void {
    this.ui.cancelPending();
    this.userEntryBindings.cancelAll();
    this.userQuoteBindings.cancelAll();
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const cleanup of this.bindingCleanups.splice(0).reverse()) cleanup();
    this.approvedToolCalls.clear();
  }

  /** Recreates official SDK objects only while Pi is idle; changing the Manager preserves Session identity. */
  private async rebuildRuntime(replacement?: SessionManager): Promise<void> {
    await rebuildSessionRuntime(this.runtimeState, {
      runtime: this.runtime,
      replacement,
      invalid: this.isInvalid,
      detach: () => this.detachSession(),
      onBusyChange: this.notifyOverview,
      initialize: (manager, publish) => this.initialize(manager, publish),
      invalidate: (message) => this.invalidate(message),
    });
  }

  private readonly notifyOverview = (): void => {
    this.options.repository.runtime.changes.overviewChanged(this.metadata.sessionId);
  };

  private acceptEvent(event: AgentSessionEvent): void {
    acceptHostEvent(event, {
      onBusyChange: this.notifyOverview,
      isInvalid: () => this.isInvalid,
      operation: this.operation,
      stream: this.stream,
      reconcile: () => this.reconcile(),
      approvedToolCalls: this.approvedToolCalls,
      userEntryBindings: this.userEntryBindings,
      runs: this.content.runs,
      invalidate: () => this.invalidate(),
    });
  }

  private reconcile(): void {
    if (this.isInvalid) return;
    this.metadata = reconcileHostMetadata(this.session.sessionManager, this.options.repository);
    this.stream.publishState(() => this.projection.state());
  }

  private recoverTools(): void {
    try {
      this.content.recoverTools(this.session.sessionManager);
      // Pi rebuilds provider context from the canonical SessionManager after recovery appends.
      this.session.refreshContext();
    } catch (error) {
      this.invalidate();
      throw error;
    }
  }

  private invalidate(message = "Session persistence failed; reload the persisted Session."): void {
    this.invalidError ??= new Error(message);
    this.notifyOverview();
    if (this.session) {
      this.session.agent.clearAllQueues();
      this.session.agent.abort();
      void this.session.abort().catch(() => undefined);
    }
  }
}
