import type { RunSnapshot, SessionRuntimeSnapshot, ToolApprovalDecision } from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import { SessionNotFoundError } from "../errors.js";
import type { SessionRegistry } from "../registry.js";
import type { SessionRepository } from "../repository.js";
import type { RuntimeQueries } from "./runtime-queries.js";
import type { SessionRuntimeStorage } from "./runtime-storage.js";
import { RuntimeReplayStream } from "./runtime-replay-stream.js";
import { readRunDraft } from "./runtime-draft.js";
import { readUnloadedSessionSnapshot } from "./runtime-product-snapshot.js";
import type { TelemetryService } from "../../telemetry/service.js";
import { withRuntimePerformance } from "../stream/stream-performance.js";
import { readSessionNotifications } from "./session-notifications.js";
import { SessionOverviewStream } from "./session-overview-stream.js";
import type { AttachmentService } from "../../attachment/service.js";

/** Inspection reads SQLite directly; only explicit cancellation may load a Host for recovery. */
export class SessionRuntimeService {
  public constructor(
    private readonly repository: SessionRepository,
    private readonly registry: SessionRegistry,
    private readonly traces: TelemetryService,
    private readonly attachments: AttachmentService,
    private readonly onSessionStream?: (sessionId: string) => void,
  ) {}

  /**
   * 读取全局回复完成及等待作答通知，不加载任何会话运行实例。
   * @param afterId - 上次扫描水位；省略时仅建立基线。
   * @returns 有界通知页及下次水位，不重放基线之前的事件。
   */
  public notifications(afterId?: string) {
    return readSessionNotifications(this.repository.runtime, afterId);
  }

  /** 从已确认通知水位打开全局流，省略时只跟踪新通知；不借用会话 Host。 */
  public overview(afterId?: string): SessionOverviewStream {
    return new SessionOverviewStream(this.repository.runtime, this.registry, afterId);
  }

  /** Lists registered Runs across branches using a Session-bound keyset cursor. */
  public listRuns(sessionId: string, cursor?: string, limit?: number) {
    this.requireSession(sessionId);
    return this.repository.runtime.queries.listRuns(sessionId, cursor, limit);
  }

  /** Reads a Run by its composite identity, without creating an executor. */
  public getRun(sessionId: string, runId: string) {
    this.requireSession(sessionId);
    const run = this.repository.runtime.getRun(sessionId, runId);
    if (!run) throw new ApiServiceError("RUN_NOT_FOUND", "Run 不存在。");
    return run;
  }

  /** Captures Run control and both watermarks from one read view; only the live tail is transient. */
  public runSnapshot(sessionId: string, runId: string): RunSnapshot {
    return this.repository.runtime.readView(() => ({
      run: this.getRun(sessionId, runId),
      latestRecordId: this.repository.runtime.latestRunRecordId(sessionId, runId),
      latestEventSeq: this.repository.runtime.latestEventSeq(sessionId, runId),
      previews: this.previewTail(sessionId).filter((preview) => preview.runId === runId),
      draft: readRunDraft(this.repository.runtime, sessionId, runId),
      entries: this.repository.runtime.inspection.entries(sessionId, runId),
      toolInvocations: this.listInvocations({ sessionId, runId }),
      approvals: this.repository.runtime.inspection.approvals(sessionId, runId),
    }));
  }

  /** Captures a Session's durable control watermark without loading its native Pi tree. */
  public sessionSnapshot(sessionId: string): SessionRuntimeSnapshot {
    return this.repository.runtime.readView(() => {
      this.requireSession(sessionId);
      const activeRun = this.repository.runtime.getActiveRun(sessionId);
      const host = this.registry.peek(sessionId);
      return {
        sessionId,
        activeRun,
        latestRecordId: this.repository.runtime.latestRecordId(sessionId),
        previews: this.previewTail(sessionId),
        draft: activeRun ? readRunDraft(this.repository.runtime, sessionId, activeRun.id) : null,
        product:
          host && !host.isInvalid
            ? host.projection.snapshot(false)
            : readUnloadedSessionSnapshot(this.repository, sessionId, activeRun, this.attachments),
      };
    });
  }

  /** Reads Run-native bodies without loading its SessionManager; record cursors stay Run-scoped. */
  public entries(sessionId: string, runId: string, afterId?: string, limit?: number) {
    return this.repository.runtime.readView(() => {
      this.requireSession(sessionId);
      return this.repository.runtime.inspection.entries(sessionId, runId, afterId, limit);
    });
  }

  /** Native body slices are read by exact Session/Entry identity; inspection never loads Pi. */
  public entryChunk(sessionId: string, entryId: string, offset: number) {
    this.requireSession(sessionId);
    return this.repository.runtime.inspection.entryChunk(sessionId, entryId, offset);
  }

  /** Reads persisted approvals in a bounded Run-scoped page without body scans. */
  public approvals(sessionId: string, runId: string, cursor?: string, limit?: number) {
    return this.repository.runtime.readView(() => {
      this.requireSession(sessionId);
      return this.repository.runtime.inspection.approvals(sessionId, runId, cursor, limit);
    });
  }

  /** Continues a fixed draft page even after its response completes or the Run reopens. */
  public draft(sessionId: string, runId: string, cursor?: string) {
    return this.repository.runtime.readView(() => {
      this.requireSession(sessionId);
      return readRunDraft(this.repository.runtime, sessionId, runId, cursor);
    });
  }

  private previewTail(sessionId: string) {
    const host = this.registry.peek(sessionId);
    return host && !host.isInvalid ? host.runs.snapshotPreviews() : [];
  }

  /** Opens read-only replay across future Host lifetimes; no cursor starts at the snapshot watermark. */
  public stream(input: { sessionId: string; runId?: string; after?: string }) {
    const stream = new RuntimeReplayStream(this.repository.runtime, input, input.after, () =>
      input.runId === undefined
        ? { event: "session_snapshot", data: this.sessionSnapshot(input.sessionId) }
        : { event: "run_snapshot", data: this.runSnapshot(input.sessionId, input.runId) },
    );
    if (input.runId === undefined) {
      this.onSessionStream?.(input.sessionId);
    }
    return withRuntimePerformance(stream, input.sessionId, this.traces);
  }

  /** Returns a bounded call list; an explicit null parent selects roots only. */
  public listInvocations(input: Parameters<RuntimeQueries["listInvocations"]>[0]) {
    this.requireSession(input.sessionId);
    return this.repository.runtime.queries.listInvocations(input);
  }

  /** 按明确的原生正文关联读取工具输入和结果。 */
  public invocationDetail(sessionId: string, id: string) {
    return this.repository.runtime.readView(() => {
      this.requireSession(sessionId);
      return this.repository.runtime.queries.invocationDetail(sessionId, id);
    });
  }

  /** Returns a bounded exact metadata batch and its watermark from one SQLite view, without a Host. */
  public invocationSummaries(sessionId: string, ids: readonly string[]) {
    return this.repository.runtime.readView(() => {
      this.requireSession(sessionId);
      const toolInvocations = this.repository.runtime.queries.invocationSummaries(sessionId, ids);
      return {
        toolInvocations,
        bindings: this.repository.runtime.queries.invocationLocators(sessionId, toolInvocations),
        latestRecordId: this.repository.runtime.latestRecordId(sessionId),
      };
    });
  }

  /** Restores only unfinished call identities; concurrent completions are reflected by exact metadata reads. */
  public unfinishedInvocations(sessionId: string, runId: string, after?: string, limit?: number) {
    return this.repository.runtime.readView(() => {
      this.requireSession(sessionId);
      return {
        ...this.repository.runtime.queries.unfinishedInvocations(sessionId, runId, after, limit),
        latestRecordId: this.repository.runtime.latestRecordId(sessionId),
      };
    });
  }

  /** Replays committed public events with record/byte limits; Pi/internal records are excluded. */
  public events(input: Parameters<SessionRuntimeStorage["eventsAfter"]>[0]) {
    this.requireSession(input.sessionId);
    return this.repository.runtime.eventsAfter(input);
  }

  /** Cancels only the requested Run and waits for local executors and durable finalization. */
  public async cancel(sessionId: string, runId: string) {
    const run = this.getRun(sessionId, runId);
    if (run.finishedAt !== null) return run;
    this.registry.assertStable(sessionId);
    return this.registry.withHost(sessionId, async (host) => {
      const current = this.getRun(sessionId, runId);
      if (current.finishedAt !== null) return current;
      if (host.runs.currentRun?.id !== runId)
        throw new ApiServiceError("TOOL_CALL_CONFLICT", "目标 Run 已不属于当前执行操作。");
      await host.abort();
      return this.getRun(sessionId, runId);
    });
  }

  /** Non-Run manual compaction has its own guarded stop action and never loads an idle Host. */
  public async cancelCompact(sessionId: string): Promise<void> {
    this.requireSession(sessionId);
    this.registry.assertStable(sessionId);
    await this.registry.peek(sessionId)?.workflow.cancelCompact();
  }

  /** Idempotent decisions never recreate a wait or authorize work in a replacement Host. */
  public decideApproval(sessionId: string, id: string, decision: ToolApprovalDecision) {
    this.requireSession(sessionId);
    const before = this.repository.runtime.approvals.get(sessionId, id);
    if (!before) throw new ApiServiceError("TOOL_APPROVAL_NOT_FOUND", "审批不存在。");
    const wanted = decision.decision === "approve" ? "approved" : "rejected";
    if (before.status === wanted) return before;
    if (before.status !== "pending") this.approvalConflict();
    this.registry.assertStable(sessionId);
    if (!this.registry.peek(sessionId)?.authorization.decideToolApproval(id, decision))
      this.approvalConflict();
    const saved = this.repository.runtime.approvals.get(sessionId, id);
    if (!saved || saved.status !== wanted) this.approvalConflict();
    return saved;
  }

  private requireSession(sessionId: string): void {
    if (!this.repository.getSession(sessionId)) throw new SessionNotFoundError();
  }

  private approvalConflict(): never {
    throw new ApiServiceError("TOOL_APPROVAL_CONFLICT", "审批已经结束或不再有有效的等待对象。");
  }
}
