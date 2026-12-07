import type { AgentSession, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import type { AttachmentService } from "../../attachment/service.js";
import type { ImageGenerationRepository } from "../../image-generation/repository.js";
import { SessionImageRequests } from "../../image-generation/session.js";
import type { SessionRepository } from "../repository.js";
import { SessionAttachmentStorage } from "./attachment-storage.js";
import type { HostOperation } from "./host-operation.js";
import { startImagePrompt, type ImagePromptInput } from "../../image-generation/prompt.js";
import { ApiServiceError } from "../../server/errors.js";
import { observeSessionAppends } from "../history/append-observer.js";
import { captureToolCallOrigins } from "../tools/tool-call-identity.js";
import { SessionRunLifecycle } from "../execution/run-lifecycle.js";
import type { RunFailureStage } from "../execution/run-failure.js";
import type { RuntimeStreamBudget } from "../runtime/runtime-stream-buffer.js";
import { bindSessionProjection } from "../history/projection-index.js";
import { SqliteImageRequestQueries } from "../../image-generation/sqlite-request-queries.js";
import { createSessionTaskRuntime, type SessionTaskRuntime } from "../tasks/task-runtime.js";

interface ReceptionFailureHooks {
  isInvalid: () => boolean;
  invalidate: () => void;
  reconcile: () => void;
}

/** 装配附件、图片和任务的追加边界；产品状态与结果共享会话提交事务。 */
export class SessionHostContent {
  public readonly runs: SessionRunLifecycle;
  public readonly tasks: SessionTaskRuntime;
  public attachments!: SessionAttachmentStorage;
  public images!: SessionImageRequests;
  private manager: SessionManager;
  private readonly stores = new WeakMap<
    SessionManager,
    {
      attachments: SessionAttachmentStorage;
      images: SessionImageRequests;
      committed: (entry: SessionEntry) => void;
      release: () => void;
    }
  >();
  private readonly captures = new Set<() => void>();
  public constructor(
    private readonly imageRepository: ImageGenerationRepository,
    private readonly repository: SessionRepository,
    private readonly files: AttachmentService,
    options: {
      manager: SessionManager;
      budget: RuntimeStreamBudget;
      failure: (error: unknown, stage: RunFailureStage) => void;
    },
  ) {
    this.manager = options.manager;
    this.runs = new SessionRunLifecycle({
      ...options,
      manager: () => this.manager,
      content: repository.content,
      nativeCommitted: (entries) => this.publish(this.manager, entries),
    });
    this.tasks = createSessionTaskRuntime(
      () => this.manager,
      repository.runtime,
      this.runs.tools,
      () => ({ token: this.runs.inputs.operation, run: this.runs.currentRun }),
    );
    this.runs.tools.resultBoundary = (toolCallId, result, append) =>
      this.tasks.withResult(toolCallId, result, append);
  }

  /** Installs persistence before recovery/runtime initialization, outside the attachment decorators. */
  public bind(
    manager: SessionManager,
    onAppended: (entry: SessionEntry) => void,
    onFailure: (error: unknown) => void,
  ): void {
    if (manager !== this.manager) {
      if (manager.getSessionId() !== this.manager.getSessionId() || !this.runs.canRebind)
        throw new Error("Cannot replace an active or uncommitted Session runtime.");
      this.runs.tools.reset();
      this.tasks.reset();
      this.stores.get(this.manager)?.release();
      this.manager = manager;
    }
    let store = this.stores.get(manager);
    if (!store) {
      const projection = bindSessionProjection(manager);
      this.captures.add(projection.dispose);
      const images = new SessionImageRequests(manager, this.imageRepository, this.files);
      let attachments: SessionAttachmentStorage | undefined;
      const committed = (entry: SessionEntry) => {
        captureToolCallOrigins(manager, entry);
        images.committed(entry);
        onAppended(entry);
      };
      const release = observeSessionAppends(manager, {
        decorate: () => {
          attachments = new SessionAttachmentStorage(
            manager,
            this.files,
            (message, append) => images.appendUser(message, append),
            (message) => [
              ...new Set([
                ...this.runs.inputs.attachmentsFor(message),
                ...(images.active?.sourceAttachmentId ? [images.active.sourceAttachmentId] : []),
              ]),
            ],
          );
          this.tasks.decorateRootResults();
        },
        captured: (entry) => {
          projection.appended(entry);
          images.appended(entry);
        },
        committed,
        failure: onFailure,
        commit: (entries) => this.runs.append(entries),
      });
      if (!attachments) {
        release();
        throw new Error("Session attachment capture was not installed.");
      }
      const releaseStore = () => {
        release();
        projection.dispose();
        this.captures.delete(projection.dispose);
        this.captures.delete(releaseStore);
        this.stores.delete(manager);
      };
      store = { images, attachments, committed, release: releaseStore };
      this.stores.set(manager, store);
      this.captures.add(releaseStore);
    }
    this.attachments = store.attachments;
    this.images = store.images;
  }

  /** Clears response-owned projections before publishing the settled event. */
  public settleResponse(publish: () => void): void {
    this.images.settle();
    this.tasks.reset();
    publish();
  }

  /** Removes capture decorators after all model/tool callbacks have stopped. */
  public dispose(): void {
    this.tasks.reset();
    for (const release of this.captures) release();
    this.captures.clear();
    this.runs.dispose();
  }

  /** Publishes staged settings once their eventual commit has succeeded. */
  private publish(manager: SessionManager, entries: readonly SessionEntry[]): void {
    const store = this.stores.get(manager);
    if (!store) throw new Error("Session capture has not been bound.");
    for (const entry of entries) {
      const live = manager.getEntry(entry.id);
      if (!live) throw new Error("Committed Session Entry is unavailable in Pi.");
      store.committed(live);
    }
  }

  /** Receives an image prompt and reconciles rejected reservations; uncertain writes invalidate the Host. */
  public async promptImage(
    session: AgentSession,
    operation: HostOperation,
    input: ImagePromptInput,
    hooks: ReceptionFailureHooks,
  ) {
    try {
      return await startImagePrompt(session, operation, this.images, input, () =>
        this.runs.handle(),
      );
    } catch (error) {
      // A pre-append rejection can leave a reservation without a pending runtime request.
      if (!hooks.isInvalid() && operation.kind === null && session.isIdle) {
        try {
          this.images.reconcile(input.row.requestId);
          session.refreshContext();
          hooks.reconcile();
        } catch (reconciliationError) {
          hooks.invalidate();
          throw reconciliationError;
        }
      }
      if (
        !hooks.isInvalid() &&
        this.images.reception(input.row.requestId)?.acceptance === "not_accepted" &&
        !(error instanceof ApiServiceError)
      )
        throw new ApiServiceError(
          "IMAGE_REQUEST_NOT_ACCEPTED",
          "图片请求未被接受，保留原请求 ID 后可显式重提。",
        );
      throw error;
    }
  }

  /** Closes interrupted runtime calls and reconciles image receptions before constructing model context. */
  public recoverInitial(): void {
    this.runs.recoverInterrupted(
      (identity, result) => this.attachments.appendChildResult(identity, result),
      (run) => {
        const requestId = new SqliteImageRequestQueries(this.repository.runtime, run.sessionId)
          .windowRequestIds([run.id])
          .values()
          .next().value;
        if (requestId) this.images.recoverRequest(requestId);
      },
    );
    this.images.reconcile();
    this.images.settle(true);
  }

  /** Closes current-operation calls after their executors stop, without replaying tools. */
  public recoverTools(manager: SessionManager): void {
    if (manager.getSessionId() !== this.runs.currentRun?.sessionId) return;
    this.runs.recoverTools((identity, result) =>
      this.attachments.appendChildResult(identity, result),
    );
  }
}
