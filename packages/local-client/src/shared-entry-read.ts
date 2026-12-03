import type { PiSessionEntry, SessionEntryReference } from "@meerkat/protocol";
import { getMeerkatConnectionScope, MeerkatApiError } from "./connection.js";

/** Identified before any chunk data is decoded, allowing stale locators to fail before loading the body. */
export interface NativeEntryIdentity {
  recordId: string;
  byteLength: number;
}
/** Physical identity accompanies the one decoded body so each consumer can validate its own pinned locator. */
export interface NativeEntryRead extends NativeEntryIdentity {
  entry: PiSessionEntry;
}
type ReadBody = (
  signal: AbortSignal,
  identified: (identity: NativeEntryIdentity) => void,
) => Promise<NativeEntryRead>;

interface Consumer {
  reference: SessionEntryReference | undefined;
  signal: AbortSignal | undefined;
  bytes: number;
  resolve: (entry: PiSessionEntry) => void;
  reject: (error: unknown) => void;
  abort: () => void;
}
interface EntryReadJob {
  key: string;
  sessionId: string;
  entryId: string;
  scope: AbortSignal;
  controller: AbortController;
  state: "queued" | "reading" | "finished";
  consumers: Set<Consumer>;
  bytes: number;
  identity: NativeEntryIdentity | null;
  read: ReadBody;
  invalidate: () => void;
}

const JOB_LIMIT = 64;
const CONSUMER_LIMIT = 64;
const METADATA_BYTE_LIMIT = 1024 * 1024;
const byScope = new WeakMap<AbortSignal, Map<string, EntryReadJob>>();
const jobs = new Set<EntryReadJob>();
const queued = new Set<EntryReadJob>();
let reading = false;
let metadataBytes = 0;

/**
 * Shares only in-flight immutable Entry reads within one Backend lifetime, with one decoder and bounded waiting metadata.
 * Consumers own cancellation and locator validation; decoded Entries are shared read-only and are never cached here.
 */
export async function shareSessionEntryRead(
  sessionId: string,
  entryId: string,
  reference: SessionEntryReference | undefined,
  signal: AbortSignal | undefined,
  read: ReadBody,
): Promise<PiSessionEntry> {
  signal?.throwIfAborted();
  const scope = getMeerkatConnectionScope();
  const key = JSON.stringify([sessionId, entryId]);
  const lookup = byScope.get(scope) ?? new Map<string, EntryReadJob>();
  byScope.set(scope, lookup);
  let job = lookup.get(key);
  if (
    reference &&
    (reference.sessionId !== sessionId ||
      reference.id !== entryId ||
      (job?.identity && !matchesIdentity(reference, job.identity)))
  )
    throw new Error("Native body reference identity mismatch.");
  const bytes = 256 + (reference ? JSON.stringify(reference).length * 2 : 0);
  const added = bytes + (job ? 0 : key.length * 2 + 256);
  if (
    (!job && jobs.size >= JOB_LIMIT) ||
    (job && job.consumers.size >= CONSUMER_LIMIT) ||
    metadataBytes + added > METADATA_BYTE_LIMIT
  )
    throw new MeerkatApiError("STORAGE_BACKPRESSURE", "原生正文读取队列已满。");
  if (!job) {
    const created: EntryReadJob = {
      key,
      sessionId,
      entryId,
      scope,
      controller: new AbortController(),
      state: "queued",
      consumers: new Set(),
      bytes: key.length * 2 + 256,
      read,
      identity: null,
      invalidate: () => cancel(created, scope.reason),
    };
    job = created;
    metadataBytes += created.bytes;
    lookup.set(key, created);
    jobs.add(created);
    queued.add(created);
    scope.addEventListener("abort", created.invalidate, { once: true });
  }
  const selected = job;
  return new Promise((resolve, reject) => {
    const consumer: Consumer = {
      reference: reference ? { ...reference } : undefined,
      signal,
      bytes,
      resolve,
      reject,
      abort: () => {
        removeConsumer(selected, consumer);
        reject(signal?.reason);
        if (!selected.consumers.size) cancel(selected, signal?.reason);
      },
    };
    metadataBytes += bytes;
    selected.consumers.add(consumer);
    signal?.addEventListener("abort", consumer.abort, { once: true });
    dispatch();
  });
}

function dispatch(): void {
  if (reading) return;
  const job = queued.values().next().value;
  if (!job) return;
  queued.delete(job);
  job.state = "reading";
  reading = true;
  void run(job);
}

async function run(job: EntryReadJob): Promise<void> {
  try {
    const result = await job.read(job.controller.signal, (identity) => identify(job, identity));
    job.controller.signal.throwIfAborted();
    if (result.entry.id !== job.entryId) throw new Error("Native body identity mismatch.");
    release(job);
    for (const consumer of job.consumers) {
      removeConsumer(job, consumer);
      const reference = consumer.reference;
      if (
        reference &&
        (reference.sessionId !== job.sessionId ||
          reference.id !== result.entry.id ||
          reference.recordId !== result.recordId ||
          reference.byteLength !== result.byteLength ||
          reference.parentId !== result.entry.parentId)
      )
        consumer.reject(new Error("Native body reference identity mismatch."));
      else consumer.resolve(result.entry);
    }
  } catch (error) {
    release(job);
    rejectConsumers(job, error);
  } finally {
    reading = false;
    dispatch();
  }
}

/** Validates consumers already waiting for the first slice; later joiners reuse the same physical identity. */
function identify(job: EntryReadJob, identity: NativeEntryIdentity): void {
  job.identity = identity;
  for (const consumer of job.consumers) {
    if (!consumer.reference || matchesIdentity(consumer.reference, identity)) continue;
    removeConsumer(job, consumer);
    consumer.reject(new Error("Native body reference identity mismatch."));
  }
  if (!job.consumers.size) cancel(job, new Error("Native body has no remaining consumers."));
}

function matchesIdentity(reference: SessionEntryReference, identity: NativeEntryIdentity): boolean {
  return reference.recordId === identity.recordId && reference.byteLength === identity.byteLength;
}

/** A cancelled consumer never keeps its page/action alive while other consumers still need the body. */
function removeConsumer(job: EntryReadJob, consumer: Consumer): void {
  if (!job.consumers.delete(consumer)) return;
  consumer.signal?.removeEventListener("abort", consumer.abort);
  metadataBytes -= consumer.bytes;
}

function rejectConsumers(job: EntryReadJob, error: unknown): void {
  for (const consumer of job.consumers) {
    removeConsumer(job, consumer);
    consumer.reject(error);
  }
}

function cancel(job: EntryReadJob, error: unknown): void {
  if (job.state === "finished") return;
  job.controller.abort(error);
  const lookup = byScope.get(job.scope);
  if (lookup?.get(job.key) === job) lookup.delete(job.key);
  rejectConsumers(job, error);
  // A running transport retains the single slot until it exits, including after connection replacement.
  if (job.state === "queued") release(job);
}

function release(job: EntryReadJob): void {
  if (job.state === "finished") return;
  job.state = "finished";
  const lookup = byScope.get(job.scope);
  if (lookup?.get(job.key) === job) lookup.delete(job.key);
  job.scope.removeEventListener("abort", job.invalidate);
  queued.delete(job);
  jobs.delete(job);
  metadataBytes -= job.bytes;
}
