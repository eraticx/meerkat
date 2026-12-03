import { getSessionEntry, resolveSessionEntryPage } from "@meerkat/local-client";
import type { PiSessionEntry, SessionEntryReference } from "@meerkat/protocol";
import { RuntimeResyncRequired } from "./session-runtime-draft";

interface EntryJob {
  id: string;
  bytes: number;
  reference?: SessionEntryReference;
  responseKey?: string;
}
export type RuntimeEntryRead = { generation: number; job: EntryJob } & (
  { ok: true; entry: PiSessionEntry } | { ok: false; error: unknown }
);

/** A bounded identity queue loads one canonical body independently from the live stream, without caching past bodies. */
export class SessionRuntimeEntries {
  private readonly jobs: EntryJob[] = [];
  private readonly pending = new Map<string, EntryJob>();
  private generation = 0;
  private pendingBytes = 0;
  private controller = new AbortController();

  public constructor(
    private readonly sessionId: string,
    private readonly signal: AbortSignal,
  ) {}

  /** New snapshots cancel old reads; their eventual results cannot alter the replacement view. */
  public reset(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.generation += 1;
    this.jobs.length = 0;
    this.pending.clear();
    this.pendingBytes = 0;
  }

  public get hasWork(): boolean {
    return this.jobs.length > 0;
  }
  public get hasResponse(): boolean {
    return [...this.pending.values()].some((job) => job.responseKey !== undefined);
  }
  public has(id: string): boolean {
    return this.pending.has(id);
  }
  public get pendingIds(): string[] {
    return [...this.pending.keys()];
  }

  /** Coalesces message/live references; final Assistant bodies retain their draft until the body arrives. */
  public enqueue(id: string, reference?: SessionEntryReference, responseKey?: string): void {
    const previous = this.pending.get(id);
    if (previous) {
      const next = {
        ...previous,
        ...(responseKey ? { responseKey } : {}),
        ...(reference ? { reference } : {}),
      };
      next.bytes = jobBytes(next);
      if (this.pendingBytes + next.bytes - previous.bytes > 1024 * 1024)
        throw new RuntimeResyncRequired("Native body identity queue exceeded its byte budget.");
      this.pendingBytes += next.bytes - previous.bytes;
      Object.assign(previous, next);
      return;
    }
    if (this.pending.size >= 512)
      throw new RuntimeResyncRequired("Native body identity queue exceeded its budget.");
    const job: EntryJob = {
      id,
      bytes: 0,
      ...(reference ? { reference } : {}),
      ...(responseKey ? { responseKey } : {}),
    };
    job.bytes = jobBytes(job);
    if (this.pendingBytes + job.bytes > 1024 * 1024)
      throw new RuntimeResyncRequired("Native body identity queue exceeded its byte budget.");
    this.pendingBytes += job.bytes;
    this.pending.set(id, job);
    this.jobs.push(job);
  }

  /** The stream multiplexer owns concurrency: only one call may be outstanding. Failures remain attached to their generation. */
  public async readNext(): Promise<RuntimeEntryRead> {
    const job = this.jobs.shift();
    if (!job) throw new Error("Native body identity queue is empty.");
    const generation = this.generation;
    const signal = AbortSignal.any([this.signal, this.controller.signal]);
    try {
      const page = job.reference
        ? await resolveSessionEntryPage(
            this.sessionId,
            { entries: [], entryReferences: [job.reference], entryOrder: [job.id] },
            signal,
          )
        : { entries: [await getSessionEntry(this.sessionId, job.id, signal)] };
      const entry = page.entries[0];
      if (!entry) throw new Error("Native reference did not resolve.");
      return { generation, job, ok: true, entry };
    } catch (error) {
      return { generation, job, ok: false, error };
    }
  }

  /** Returns only a current-generation result; cancelled old reads are ignored even when their HTTP request completed. */
  public accept(result: RuntimeEntryRead): PiSessionEntry | null {
    if (result.generation !== this.generation) return null;
    this.pending.delete(result.job.id);
    this.pendingBytes -= result.job.bytes;
    if (!result.ok) throw result.error;
    if (
      result.entry.id !== result.job.id ||
      (result.job.reference && result.entry.parentId !== result.job.reference.parentId)
    )
      throw new RuntimeResyncRequired("Native body reference identity changed.");
    return result.entry;
  }

  public dispose(): void {
    this.reset();
    this.controller.abort();
  }
}

function jobBytes(job: EntryJob): number {
  return (
    new TextEncoder().encode(JSON.stringify([job.id, job.reference, job.responseKey])).byteLength *
    2
  );
}
