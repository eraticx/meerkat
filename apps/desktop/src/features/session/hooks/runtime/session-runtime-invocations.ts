import {
  getSessionToolInvocationSummaries,
  listUnfinishedRunToolInvocations,
} from "@meerkat/local-client";
import {
  TOOL_INPUT_ENTRY_TYPE,
  TOOL_RESULT_ENTRY_TYPE,
  toolEntryIdentitySchema,
  type PiSessionEntry,
  type ToolInvocationBatch,
} from "@meerkat/protocol";
import { RuntimeResyncRequired } from "./session-runtime-draft";

interface MetadataJob {
  id: string;
  bytes: number;
  wanted: string;
  reading: boolean;
}
export type RuntimeInvocationRead = { generation: number } & (
  | { ok: true; kind: "metadata"; ids: readonly string[]; batch: ToolInvocationBatch }
  | {
      ok: true;
      kind: "unfinished";
      page: Awaited<ReturnType<typeof listUnfinishedRunToolInvocations>>;
    }
  | { ok: false; error: unknown }
);

/** Bounded exact metadata reads run independently from native bodies and streaming previews. */
export class SessionRuntimeInvocations {
  private readonly jobs = new Map<string, MetadataJob>();
  private readonly marks = new Map<string, string>();
  private controller = new AbortController();
  private generation = 0;
  private bytes = 0;
  private recovery: { runId: string; cursor: string } | null = null;

  public constructor(
    private readonly sessionId: string,
    private readonly signal: AbortSignal,
  ) {}

  /** A replacement snapshot invalidates pending reads and all earlier control watermarks. */
  public reset(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.generation += 1;
    this.jobs.clear();
    this.marks.clear();
    this.bytes = 0;
    this.recovery = null;
  }

  public get hasWork(): boolean {
    return this.recovery !== null || [...this.jobs.values()].some((job) => !job.reading);
  }

  /** The stream is already subscribed; old unfinished calls page independently while new starts follow committed events. */
  public recover(runId: string): void {
    this.recovery = { runId, cursor: "" };
  }

  /** A metadata read may already include a completion newer than a queued live progress frame. */
  public acceptsProgress(id: string, atRecordId: string): boolean {
    return BigInt(atRecordId) >= BigInt(this.marks.get(id) ?? "0");
  }

  /** Fork-inherited Custom Entries never manufacture invocation ownership in the new Session. */
  public observe(entry: PiSessionEntry): void {
    if (
      entry.type !== "custom" ||
      ![TOOL_INPUT_ENTRY_TYPE, TOOL_RESULT_ENTRY_TYPE].includes(entry.customType)
    )
      return;
    const parsed = toolEntryIdentitySchema.safeParse(entry.data);
    if (parsed.success && parsed.data.sessionId === this.sessionId)
      this.enqueue(parsed.data.invocationId);
  }

  /** Coalesces one call's updates; a newer event arriving during a read cannot be acknowledged by an older batch. */
  public enqueue(id: string, wanted = "0"): void {
    if (BigInt(this.marks.get(id) ?? "-1") >= BigInt(wanted)) return;
    const previous = this.jobs.get(id);
    if (previous) {
      if (BigInt(wanted) > BigInt(previous.wanted)) previous.wanted = wanted;
      return;
    }
    const bytes = new TextEncoder().encode(id).byteLength * 2 + 128;
    if (this.jobs.size >= 512 || this.bytes + bytes > 1024 * 1024)
      throw new RuntimeResyncRequired("Invocation identity queue exceeded its budget.");
    this.jobs.set(id, { id, bytes, wanted, reading: false });
    this.bytes += bytes;
  }

  /** Reads at most 32 identities at one database watermark; the multiplexer owns single-request concurrency. */
  public async readNext(): Promise<RuntimeInvocationRead> {
    const selected = [...this.jobs.values()].filter((job) => !job.reading).slice(0, 32);
    for (const job of selected) job.reading = true;
    const ids = selected.map((job) => job.id);
    const generation = this.generation;
    const signal = AbortSignal.any([this.signal, this.controller.signal]);
    try {
      if (!selected.length) {
        if (!this.recovery) throw new Error("Invocation identity queue is empty.");
        return {
          generation,
          ok: true,
          kind: "unfinished",
          page: await listUnfinishedRunToolInvocations(this.sessionId, this.recovery.runId, {
            cursor: this.recovery.cursor,
            limit: 32,
            signal,
          }),
        };
      }
      return {
        generation,
        ids,
        ok: true,
        kind: "metadata",
        batch: await getSessionToolInvocationSummaries(this.sessionId, ids, signal),
      };
    } catch (error) {
      return { generation, ok: false, error };
    }
  }

  /** Applies only the current generation and schedules missing direct parents without reading other history. */
  public accept(result: RuntimeInvocationRead): ToolInvocationBatch | null {
    if (result.generation !== this.generation) return null;
    if (!result.ok) throw result.error;
    if (result.kind === "unfinished") {
      if (!this.recovery)
        throw new RuntimeResyncRequired("Unfinished recovery lost its Run scope.");
      const next = result.page.nextCursor;
      if (next !== null && next <= this.recovery.cursor)
        throw new RuntimeResyncRequired("Unfinished call cursor did not advance.");
      this.recovery = next === null ? null : { ...this.recovery, cursor: next };
      for (const call of result.page.toolInvocations)
        this.enqueue(call.id, result.page.latestRecordId ?? "0");
      return null;
    }
    const mark = result.batch.latestRecordId ?? "0";
    for (const id of result.ids) {
      const job = this.jobs.get(id);
      if (!job) throw new RuntimeResyncRequired("Invocation metadata lost a pending identity.");
      this.marks.delete(id);
      this.marks.set(id, mark);
      if (this.marks.size > 4096) {
        const oldest = this.marks.keys().next().value;
        if (oldest !== undefined) this.marks.delete(oldest);
      }
      if (BigInt(job.wanted) > BigInt(mark)) job.reading = false;
      else {
        this.jobs.delete(id);
        this.bytes -= job.bytes;
      }
    }
    for (const call of result.batch.toolInvocations)
      if (call.parentInvocationId) this.enqueue(call.parentInvocationId);
    return result.batch;
  }

  public dispose(): void {
    this.reset();
    this.controller.abort();
  }
}
