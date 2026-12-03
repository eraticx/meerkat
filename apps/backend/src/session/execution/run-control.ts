import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  PLAN_EXECUTION_ENTRY_TYPE,
  RESPONSE_STOP_ENTRY_TYPE,
  TASK_GROUP_STATE_ENTRY_TYPE,
  taskGroupStateEntrySchema,
  type TaskGroupStateEntry,
  responseStopDataSchema,
  type RunSummary,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import type { ResponseOperation } from "./response-operation.js";
import type { RuntimeTransaction } from "../runtime/runtime-transaction.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import { inconsistent, rowNullableText } from "../runtime/runtime-sql.js";
import { recoveredRunStopTarget } from "./run-recovery-stop.js";
import { batchSessionAppends } from "../history/append-observer.js";
import { sessionEntry } from "../history/session-history.js";

/** One live question segment; the opaque token rejects callbacks from a previous Host operation. */
export interface ActiveRunOperation {
  readonly token: ResponseOperation;
  runId: string | null;
  responseKey: string | null;
  lastResponseKey: string | null;
  lastStopReason: string | null;
  inputConsumed: boolean;
}

/** Transactional question identity and terminal control facts. */
export class RunControl {
  private stopEnd: {
    targetEntryId: string | null;
    taskGroupId: string | null;
    finish: (transaction: RuntimeTransaction) => void;
  } | null = null;
  public constructor(
    private readonly manager: () => SessionManager,
    private readonly storage: SessionRuntimeStorage,
  ) {}

  /** Resolves the original accepted input; inherited fork history locates its input through ancestors. */
  public continuationInput(rootId: string): string {
    const row = this.storage.sql.get(
      "SELECT run_id FROM run_event WHERE session_id = ? AND run_event.entry_id IS NOT NULL AND run_event.entry_id = ?",
      this.sessionId,
      rootId,
    );
    if (!row) throw inconsistent("续写根正文缺失。");
    const runId = rowNullableText(row, "run_id");
    if (runId) return runId;
    let entry = sessionEntry(this.manager(), rootId);
    while (entry) {
      if (
        (entry.type === "message" && entry.message.role === "user") ||
        (entry.type === "custom_message" && entry.customType === PLAN_EXECUTION_ENTRY_TYPE)
      )
        return entry.id;
      entry = entry.parentId ? sessionEntry(this.manager(), entry.parentId) : undefined;
    }
    throw new ApiServiceError("SESSION_CONTINUATION_INVALID", "续写无法定位原始输入。");
  }

  /** Closes one question after its model, tools and cancellation boundaries have settled. */
  public finishInTransaction(
    transaction: RuntimeTransaction,
    operation: ActiveRunOperation,
    error?: unknown,
  ): void {
    if (!operation.runId) return;
    const run = this.storage.getRun(this.sessionId, operation.runId);
    if (!run) throw inconsistent("待结束 Run 缺失。");
    if (["completed", "failed", "cancelled", "interrupted"].includes(run.status)) return;
    if (run.status === "cancelling") {
      transaction.transitionRun(this.sessionId, run.id, run.status, "cancelled", "USER_CANCELLED");
      return;
    }
    const failed =
      error !== undefined ||
      operation.lastStopReason === "error" ||
      operation.lastStopReason === null ||
      run.status !== "running";
    const interrupted =
      operation.lastStopReason === "aborted" || operation.token.settledEvent?.aborted === true;
    transaction.transitionRun(
      this.sessionId,
      run.id,
      run.status,
      interrupted ? "interrupted" : failed ? "failed" : "completed",
      interrupted
        ? "MODEL_ABORTED"
        : failed
          ? error !== undefined
            ? "RUN_FAILED"
            : "MODEL_FAILED"
          : null,
    );
  }

  /** 停止或失败时，将暂停事实、可选停止标记和 Run 终态放入同一追加事务。 */
  public finish(operation: ActiveRunOperation, error?: unknown) {
    const run = operation.runId ? this.storage.getRun(this.sessionId, operation.runId) : null;
    const stopped =
      operation.token.abortRequested ||
      operation.lastStopReason === "aborted" ||
      operation.token.settledEvent?.aborted === true ||
      run?.status === "cancelling";
    const failed =
      error !== undefined ||
      operation.lastStopReason === "error" ||
      operation.lastStopReason === null ||
      run?.status !== "running";
    const pause =
      run && (stopped || failed)
        ? this.storage.taskGroups.pauseState(this.sessionId, run.id, stopped ? "stopped" : "failed")
        : null;
    return this.appendEnd(operation.token.stopTargetEntryId, pause, (transaction) =>
      this.finishInTransaction(transaction, operation, error),
    );
  }

  /** 重启恢复只暂停已关联组，不恢复原工具许可；暂停事实与 Run 终态同事务提交。 */
  public finishRecovery(run: RunSummary) {
    const target =
      run.status === "cancelling"
        ? recoveredRunStopTarget(this.storage, this.sessionId, run.id, this.manager().getLeafId())
        : null;
    const pause = this.storage.taskGroups.pauseState(this.sessionId, run.id, "restarted");
    return this.appendEnd(target, pause, (transaction) =>
      transaction.transitionRun(
        this.sessionId,
        run.id,
        run.status,
        run.status === "cancelling" ? "cancelled" : "interrupted",
        "BACKEND_RESTARTED",
      ),
    );
  }

  /** Called before native COMMIT; only the matching staged stop and task pause may finish its owning Run. */
  public captureStopEnd(transaction: RuntimeTransaction, entries: readonly SessionEntry[]): void {
    const ending = this.stopEnd;
    if (!ending) return;
    const containsStop =
      ending.targetEntryId === null ||
      entries.some((entry) => {
        if (entry.type !== "custom" || entry.customType !== RESPONSE_STOP_ENTRY_TYPE) return false;
        const data = responseStopDataSchema.safeParse(entry.data);
        return data.success && data.data.targetEntryId === ending.targetEntryId;
      });
    const containsPause =
      ending.taskGroupId === null ||
      entries.some(
        (entry) =>
          entry.type === "custom" &&
          entry.customType === TASK_GROUP_STATE_ENTRY_TYPE &&
          taskGroupStateEntrySchema.parse(entry.data).group.groupId === ending.taskGroupId,
      );
    if (!containsStop || !containsPause) throw inconsistent("Run 终态缺少同批停止或任务暂停事实。");
    ending.finish(transaction);
  }

  private appendEnd(
    targetEntryId: string | null,
    pause: TaskGroupStateEntry | null,
    finish: (transaction: RuntimeTransaction) => void,
  ) {
    if (!targetEntryId && !pause) return this.storage.write(finish);
    if (this.stopEnd) throw inconsistent("停止收尾不能重入。");
    this.stopEnd = { targetEntryId, taskGroupId: pause?.group.groupId ?? null, finish };
    try {
      batchSessionAppends(this.manager(), () => {
        if (pause) this.manager().appendCustomEntry(TASK_GROUP_STATE_ENTRY_TYPE, pause);
        if (targetEntryId)
          this.manager().appendCustomEntry(RESPONSE_STOP_ENTRY_TYPE, { version: 1, targetEntryId });
      });
    } finally {
      this.stopEnd = null;
    }
    return undefined;
  }

  private get sessionId(): string {
    return this.manager().getSessionId();
  }
}
