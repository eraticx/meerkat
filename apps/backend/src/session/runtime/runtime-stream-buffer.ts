import {
  streamPreviewSchema,
  type SessionRuntimeEvent,
  type StreamPreview,
} from "@meerkat/protocol";

import { ApiServiceError } from "../../server/errors.js";
import type { SessionRuntimeStorage } from "./runtime-storage.js";
import { prepareRuntimeEvent, type PreparedRuntimeEvent } from "./runtime-event-writer.js";

const FLUSH_INTERVAL_MS = 1_000;
const RUN_BYTE_LIMIT = 256 * 1024;
const INSTANCE_BYTE_LIMIT = 8 * 1024 * 1024;
const RECORD_BYTE_LIMIT = 32 * 1024;
const TRANSACTION_RECORD_LIMIT = 64;
const TRANSACTION_BYTE_LIMIT = 256 * 1024;
// Pending text, serialization and post-commit publication coexist during a synchronous flush.
const LIVE_COPY_BUDGET = 3;

interface DeltaBatch {
  preview: StreamPreview;
  chunks: string[];
  bytes: number;
  endOffset: number;
}

/** Instance-wide pending/in-flight text budget, shared by all active Session Hosts. */
export class RuntimeStreamBudget {
  private used = 0;

  public reserve(bytes: number): boolean {
    if (this.used + bytes > INSTANCE_BYTE_LIMIT) return false;
    this.used += bytes;
    return true;
  }

  public release(bytes: number): void {
    this.used -= bytes;
    if (this.used < 0) throw new Error("Runtime text budget accounting is inconsistent.");
  }

  public get pressured(): boolean {
    return this.used >= INSTANCE_BYTE_LIMIT * 0.75;
  }
}

/**
 * Sends bounded text previews immediately and merges durable deltas on a non-resetting 1s timer.
 * Control/dispatch boundaries call flush(); failures fence the owning Host through onFailure.
 */
export class RuntimeStreamBuffer {
  private readonly batches = new Map<string, DeltaBatch>();
  private readonly positions = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private reservedBytes = 0;
  private closed = false;
  private failed: unknown;

  public constructor(
    private readonly storage: SessionRuntimeStorage,
    private readonly budget: RuntimeStreamBudget,
    private readonly callbacks: {
      preview: (preview: StreamPreview) => void;
      committed: (events: readonly SessionRuntimeEvent[]) => void;
      failure: (error: unknown) => void;
    },
  ) {}

  /** Includes response positions retained until the final body/discard boundary has committed. */
  public get hasPendingWork(): boolean {
    return this.reservedBytes > 0 || this.positions.size > 0;
  }

  /** Copies only the bounded uncommitted tail at connection/snapshot boundaries, preserving its offsets. */
  public snapshotPreviews(): StreamPreview[] {
    if (this.closed) return [];
    return [...this.batches.values()].map((batch) => ({
      ...batch.preview,
      data: { ...batch.preview.data, delta: batch.chunks.join(""), endOffset: batch.endOffset },
    }));
  }

  /** Validates one visible delta before publication; never persists model tool-argument fragments. */
  public append(input: StreamPreview): void {
    if (this.closed) throw this.failed ?? new Error("Runtime text buffer is closed.");
    const preview = streamPreviewSchema.parse(input);
    if (!preview.data.delta.length) return;
    const key = JSON.stringify([
      preview.sessionId,
      preview.runId,
      preview.data.responseKey,
      preview.data.contentIndex,
      preview.type,
    ]);
    const expected = this.positions.get(key) ?? 0;
    if (preview.data.startOffset !== expected) {
      this.fail(new Error("Runtime preview has a gap or duplicate offset."));
      throw this.failed;
    }
    const bytes = Buffer.byteLength(JSON.stringify(preview)) * LIVE_COPY_BUDGET;
    if (this.reservedBytes + bytes > RUN_BYTE_LIMIT || this.budget.pressured) this.flush();
    if (bytes > RUN_BYTE_LIMIT || !this.budget.reserve(bytes)) {
      this.fail(new ApiServiceError("STORAGE_BACKPRESSURE", "模型输出缓冲区容量不足。"));
      throw this.failed;
    }
    this.reservedBytes += bytes;
    const batch = this.batches.get(key);
    if (batch) {
      batch.chunks.push(preview.data.delta);
      batch.bytes += bytes;
      batch.endOffset = preview.data.endOffset;
    } else {
      this.batches.set(key, {
        preview,
        chunks: [preview.data.delta],
        bytes,
        endOffset: preview.data.endOffset,
      });
    }
    this.positions.set(key, preview.data.endOffset);
    try {
      this.callbacks.preview(preview);
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = null;
          try {
            this.flush();
          } catch {
            /* The failure callback has already fenced the Host. */
          }
        }, FLUSH_INTERVAL_MS);
        this.timer.unref();
      }
      if (this.reservedBytes >= RUN_BYTE_LIMIT * 0.75) this.flush();
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  /** Flushes all accepted text before a response, dispatch, cancellation or terminal boundary. */
  public flush(): void {
    if (this.closed) throw this.failed ?? new Error("Runtime text buffer is closed.");
    this.clearTimer();
    if (!this.batches.size) return;
    try {
      const prepared: PreparedRuntimeEvent[] = [];
      // Encoding is outside the transaction; only scope checks, sequence allocation and writes hold it.
      for (const batch of this.batches.values()) {
        let startOffset = batch.preview.data.startOffset;
        for (const delta of splitText(batch.chunks.join(""))) {
          const endOffset = startOffset + delta.length;
          prepared.push(
            prepareRuntimeEvent(
              {
                sessionId: batch.preview.sessionId,
                runId: batch.preview.runId,
                toolInvocationId: null,
              },
              {
                type: batch.preview.type,
                data: { ...batch.preview.data, delta, startOffset, endOffset },
              },
            ),
          );
          startOffset = endOffset;
        }
        if (startOffset !== batch.endOffset)
          throw new Error("Runtime text flush changed its UTF-16 positions.");
      }
      let offset = 0;
      while (offset < prepared.length) {
        const page: PreparedRuntimeEvent[] = [];
        let bytes = 0;
        for (const event of prepared.slice(offset, offset + TRANSACTION_RECORD_LIMIT)) {
          const size = Buffer.byteLength(event.json);
          if (bytes + size > TRANSACTION_BYTE_LIMIT) {
            if (!page.length)
              throw new ApiServiceError("STORAGE_BACKPRESSURE", "单条事件超出写入预算。");
            break;
          }
          page.push(event);
          bytes += size;
        }
        const commit = this.storage.write((transaction) => {
          for (const event of page) transaction.emitPrepared(event);
        });
        offset += page.length;
        this.callbacks.committed(commit.events);
      }
      // Ownership is released only after COMMIT; a failed transaction cannot silently discard text.
      this.batches.clear();
      this.budget.release(this.reservedBytes);
      this.reservedBytes = 0;
    } catch (error) {
      this.fail(error);
      throw error;
    }
  }

  /** Complete/discard a response only after its pending text has been flushed. */
  public finishResponse(responseKey: string): void {
    this.flush();
    for (const key of this.positions.keys()) {
      const identity = JSON.parse(key) as string[];
      if (identity[2] === responseKey) this.positions.delete(key);
    }
  }

  /** Stops the timer and releases text after the Host has stopped accepting execution. */
  public dispose(): void {
    this.closed = true;
    this.clearTimer();
    this.batches.clear();
    this.positions.clear();
    this.budget.release(this.reservedBytes);
    this.reservedBytes = 0;
  }

  private fail(error: unknown): void {
    if (this.closed) return;
    this.failed = error;
    this.closed = true;
    this.clearTimer();
    this.callbacks.failure(error);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Splits by UTF-8 budget at code-point boundaries while retaining JavaScript offset semantics. */
function* splitText(text: string): Generator<string> {
  let start = 0;
  let offset = 0;
  let bytes = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character);
    if (bytes + size > RECORD_BYTE_LIMIT) {
      yield text.slice(start, offset);
      start = offset;
      bytes = 0;
    }
    bytes += size;
    offset += character.length;
  }
  if (offset > start) yield text.slice(start);
}
