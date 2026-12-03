import type { RuntimeStreamFrame } from "@meerkat/protocol";
import { SessionNotFoundError } from "../errors.js";
import type { SessionRuntimeStorage } from "./runtime-storage.js";
import { reserveStreamBytes, releaseStreamBytes } from "../stream/stream-budget.js";
import { ApiServiceError } from "../../server/errors.js";

const FRAME_LIMIT = 512;
const CONNECTION_BYTE_LIMIT = 8 * 1024 * 1024;
const COPY_BUDGET = 3;
const encodedFrames = new WeakMap<object, Map<boolean, string>>();
type QueuedFrame = { frame: RuntimeStreamFrame; bytes: number };

/** Encodes the same owned frame for budget accounting and HTTP; preview/snapshot frames have no SSE ID. */
export function encodeRuntimeStreamFrame(frame: RuntimeStreamFrame, runScoped: boolean): string {
  const key = frame.event === "preview" || frame.event === "live" ? frame.data : frame;
  const encodings = encodedFrames.get(key) ?? new Map<boolean, string>();
  let encoded = encodings.get(runScoped);
  if (encoded === undefined) {
    const cursor =
      frame.event === "committed" ? (runScoped ? frame.data.seq : frame.data.id) : null;
    if (frame.event === "committed" && cursor === null)
      throw new Error("Missing Run event cursor.");
    encoded = `${cursor === null ? "" : `id: ${cursor}\n`}event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`;
    encodings.set(runScoped, encoded);
    encodedFrames.set(key, encodings);
  }
  return encoded;
}

/**
 * Subscribes before taking its read-view snapshot, then replays committed facts from SQLite.
 * Notifications coalesce into one wakeup; only a bounded page and transient product/preview frames occupy queues.
 */
export class RuntimeReplayStream
  implements AsyncIterable<RuntimeStreamFrame>, AsyncIterator<RuntimeStreamFrame>
{
  private readonly committed: QueuedFrame[] = [];
  private readonly transient: QueuedFrame[] = [];
  private readonly releases: (() => void)[] = [];
  private initial: QueuedFrame | null = null;
  private inFlight: QueuedFrame | null = null;
  private waiter: (() => void) | null = null;
  private cursor = "0";
  private dirty = true;
  private bytes = 0;
  private reading = false;
  private closed = false;
  private failure: unknown;

  public constructor(
    private readonly storage: SessionRuntimeStorage,
    private readonly scope: { sessionId: string; runId?: string },
    after: string | undefined,
    snapshot: () => Extract<RuntimeStreamFrame, { event: "run_snapshot" | "session_snapshot" }>,
  ) {
    try {
      this.releases.push(
        storage.changes.onEvents((events) => {
          if (
            !events.some(
              (event) =>
                event.sessionId === scope.sessionId &&
                (scope.runId === undefined || event.runId === scope.runId),
            )
          )
            return;
          this.dirty = true;
          this.wake();
        }, scope.sessionId),
      );
      this.releases.push(
        storage.changes.onPreview((preview) => {
          if (
            preview.sessionId !== scope.sessionId ||
            (scope.runId !== undefined && preview.runId !== scope.runId)
          )
            return;
          try {
            this.transient.push(this.reserve({ event: "preview", data: preview }));
            this.wake();
          } catch (error) {
            this.close(error);
          }
        }, scope.sessionId),
      );
      this.releases.push(
        storage.changes.onLive(scope.sessionId, (live) => {
          if (scope.runId !== undefined && live.runId !== scope.runId) return;
          try {
            this.transient.push(this.reserve({ event: "live", data: live }));
            this.wake();
          } catch (error) {
            this.close(error);
          }
        }),
      );
      this.releases.push(
        storage.changes.onSessionDeleted((id) => {
          if (id === scope.sessionId) this.close(new SessionNotFoundError());
        }),
      );
      if (after !== undefined) storage.checkedEventCursor(scope.sessionId, scope.runId, after);
      const frame = snapshot();
      const latest =
        frame.event === "run_snapshot" ? frame.data.latestEventSeq : frame.data.latestRecordId;
      this.cursor = after ?? latest ?? "0";
      this.initial = this.reserve(frame);
    } catch (error) {
      this.close(error);
      throw error;
    }
  }

  public [Symbol.asyncIterator](): AsyncIterator<RuntimeStreamFrame> {
    return this;
  }

  /** Acknowledges the previous delivery before reading another bounded page or waiting for a wakeup. */
  public async next(): Promise<IteratorResult<RuntimeStreamFrame>> {
    if (this.reading) throw new Error("Concurrent runtime stream reads are invalid.");
    this.reading = true;
    this.releaseInFlight();
    try {
      while (true) {
        if (this.closed) {
          if (this.failure) throw this.failure;
          return { done: true, value: undefined };
        }
        if (this.initial) {
          const frame = this.initial;
          this.initial = null;
          return this.deliver(frame);
        }
        if (!this.committed.length && this.dirty) {
          this.dirty = false;
          const page = this.storage.eventsAfter({ ...this.scope, after: this.cursor, limit: 100 });
          for (const event of page.events)
            this.committed.push(this.reserve({ event: "committed", data: event }));
          this.dirty = page.nextCursor !== null;
        }
        const committed = this.committed.shift();
        if (committed) return this.deliver(committed);
        const preview = this.transient.shift();
        if (preview) return this.deliver(preview);
        await new Promise<void>((resolve) => {
          this.waiter = resolve;
        });
      }
    } catch (error) {
      this.close(error);
      throw error;
    } finally {
      this.reading = false;
    }
  }

  /** Disconnect releases queued and delivered frames even when next() is waiting for new work. */
  public async return(): Promise<IteratorResult<RuntimeStreamFrame>> {
    this.close();
    this.releaseInFlight();
    return { done: true, value: undefined };
  }

  private deliver(value: QueuedFrame): IteratorResult<RuntimeStreamFrame> {
    this.inFlight = value;
    if (value.frame.event === "committed") {
      const cursor = this.scope.runId === undefined ? value.frame.data.id : value.frame.data.seq;
      if (cursor === null) throw new Error("Missing Run event cursor.");
      this.cursor = cursor;
    }
    return { done: false, value: value.frame };
  }

  private reserve(frame: RuntimeStreamFrame): QueuedFrame {
    const bytes =
      (Buffer.byteLength(encodeRuntimeStreamFrame(frame, this.scope.runId !== undefined)) + 512) *
      COPY_BUDGET;
    const count =
      this.committed.length +
      this.transient.length +
      Number(this.initial !== null) +
      Number(this.inFlight !== null);
    if (
      this.closed ||
      count >= FRAME_LIMIT ||
      this.bytes + bytes > CONNECTION_BYTE_LIMIT ||
      !reserveStreamBytes(bytes)
    )
      throw new ApiServiceError("STORAGE_BACKPRESSURE", "事件订阅超出容量预算，请重新同步。");
    this.bytes += bytes;
    return { frame, bytes };
  }

  private wake(): void {
    const resolve = this.waiter;
    this.waiter = null;
    resolve?.();
  }

  private close(error?: unknown): void {
    if (this.closed) return;
    this.closed = true;
    this.failure = error;
    for (const release of this.releases.splice(0)) release();
    const queuedBytes = this.bytes - (this.inFlight?.bytes ?? 0);
    this.bytes -= queuedBytes;
    releaseStreamBytes(queuedBytes);
    this.initial = null;
    this.committed.length = 0;
    this.transient.length = 0;
    this.wake();
  }

  private releaseInFlight(): void {
    if (!this.inFlight) return;
    this.bytes -= this.inFlight.bytes;
    releaseStreamBytes(this.inFlight.bytes);
    this.inFlight = null;
  }
}
