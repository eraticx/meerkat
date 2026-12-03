import type { ToolInvocationStatus } from "@meerkat/protocol";
import type { RuntimeTransaction } from "../runtime/runtime-transaction.js";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";

/** Tracks only current-operation runnable/waiting work; historical tool messages are never scanned. */
export class RunActivity {
  private readonly calls = new Map<string, ToolInvocationStatus>();
  private readonly suspended = new Set<string>();
  private runnable = 0;
  private approvals = 0;
  private inputs = 0;

  /** Applies this transaction's call facts before computing the Run status in the same transaction. */
  public reconcile(
    transaction: RuntimeTransaction,
    storage: SessionRuntimeStorage,
    sessionId: string,
    runId: string,
    modelActive: boolean,
  ): void {
    for (const event of transaction.events) {
      if (event.runId !== runId || event.toolInvocationId === null) continue;
      const id = event.toolInvocationId;
      if (event.type === "tool.created") this.update(id, "pending");
      else if (event.type === "tool.status_changed") {
        this.update(id, event.data.status);
      } else if (event.type === "approval.resolved") {
        // A decision ends the wait; only the subsequent durable dispatch gate can run the tool.
        this.update(id, "pending");
      }
    }
    const run = storage.getRun(sessionId, runId);
    if (!run || !["running", "waiting_approval", "waiting_input"].includes(run.status)) return;
    const status =
      modelActive || this.runnable > 0
        ? "running"
        : this.approvals > 0
          ? "waiting_approval"
          : this.inputs > 0
            ? "waiting_input"
            : "running";
    if (status !== run.status) transaction.transitionRun(sessionId, runId, run.status, status);
  }

  /** Only a known orchestrator that actually awaits a child can suspend its own runnable work. */
  public async waitForChild<T>(
    id: string,
    action: () => Promise<T>,
    changed: () => void,
  ): Promise<T> {
    if (this.suspended.has(id)) throw new Error("Tool orchestration is already awaiting a child.");
    if (this.calls.get(id) === "running") this.runnable -= 1;
    this.suspended.add(id);
    try {
      changed();
      return await action();
    } finally {
      this.suspended.delete(id);
      if (this.calls.get(id) === "running") this.runnable += 1;
      changed();
    }
  }

  public clear(): void {
    this.calls.clear();
    this.suspended.clear();
    this.runnable = this.approvals = this.inputs = 0;
  }

  private update(id: string, next: ToolInvocationStatus): void {
    const previous = this.calls.get(id);
    this.adjust(id, previous, -1);
    if (["running", "waiting_approval", "waiting_input"].includes(next)) this.calls.set(id, next);
    else this.calls.delete(id);
    this.adjust(id, next, 1);
  }

  private adjust(id: string, status: ToolInvocationStatus | undefined, amount: number): void {
    if (status === "running" && !this.suspended.has(id)) this.runnable += amount;
    if (status === "waiting_approval") this.approvals += amount;
    if (status === "waiting_input") this.inputs += amount;
  }
}
