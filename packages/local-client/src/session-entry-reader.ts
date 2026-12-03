import {
  piSessionEntrySchema,
  sessionEntryChunkSchema,
  type PiSessionEntry,
  type SessionEntryReference,
} from "@meerkat/protocol";
import { request } from "./connection.js";
import {
  shareSessionEntryRead,
  type NativeEntryRead,
  type NativeEntryIdentity,
} from "./shared-entry-read.js";

interface EntryPage {
  entries: readonly PiSessionEntry[];
  entryReferences?: readonly SessionEntryReference[] | undefined;
  entryOrder?: readonly string[] | undefined;
}

/** Reads a canonical Entry through bounded slices; overlapping reads share a read-only result, never a retained body cache. */
export function getSessionEntry(sessionId: string, entryId: string, signal?: AbortSignal) {
  return shareSessionEntryRead(sessionId, entryId, undefined, signal, (sharedSignal, identified) =>
    readEntry(sessionId, entryId, sharedSignal, identified),
  );
}

/** Resolves a frozen locator with per-consumer identity checks; cancellation leaves other consumers' reads intact. */
export function getReferencedSessionEntry(reference: SessionEntryReference, signal?: AbortSignal) {
  const { sessionId, id } = reference;
  return shareSessionEntryRead(sessionId, id, reference, signal, (sharedSignal, identified) =>
    readEntry(sessionId, id, sharedSignal, identified),
  );
}

/**
 * Materializes a selected page in order, using one body request at a time and checking every reference identity.
 * Reading a full large body still requires memory for that body; callers decide which page to materialize.
 */
export async function resolveSessionEntryPage<T extends EntryPage>(
  sessionId: string,
  page: T,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const { entries: inlineEntries, entryReferences, entryOrder, ...rest } = page;
  const { entries, order, references } = inspectSessionEntryPage(sessionId, {
    entries: inlineEntries,
    entryReferences,
    entryOrder,
  });
  for (const reference of references)
    entries.set(reference.id, await getReferencedSessionEntry(reference, signal));
  return {
    ...rest,
    entries: order.map((id) => {
      const entry = entries.get(id);
      if (!entry) throw new Error("Native body page lost a selected identity.");
      return entry;
    }),
  };
}

/** Validates an inline/reference page without I/O; streaming callers may schedule its bodies independently. */
export function inspectSessionEntryPage(sessionId: string, page: EntryPage) {
  const { entries: inlineEntries, entryReferences = [], entryOrder } = page;
  if (page.entries.length > 256 || entryReferences.length > 256 || (entryOrder?.length ?? 0) > 256)
    throw new Error("Native body page exceeds its identity limit.");
  const entries = new Map(inlineEntries.map((entry) => [entry.id, entry]));
  if (entries.size !== page.entries.length) throw new Error("Duplicate inline native identity.");
  const identities = new Set(entries.keys());
  for (const reference of entryReferences) {
    if (reference.sessionId !== sessionId || identities.has(reference.id))
      throw new Error("Native reference scope is invalid.");
    identities.add(reference.id);
  }
  const order = entryOrder ?? page.entries.map((entry) => entry.id);
  if (
    (entryReferences.length && !entryOrder) ||
    order.length !== identities.size ||
    new Set(order).size !== order.length ||
    order.some((id) => !identities.has(id))
  )
    throw new Error("Native body page order is incomplete or conflicting.");
  return { entries, order, references: entryReferences };
}

async function readEntry(
  sessionId: string,
  entryId: string,
  signal: AbortSignal,
  identified: (identity: NativeEntryIdentity) => void,
): Promise<NativeEntryRead> {
  let offset = 0;
  let identity: string | undefined;
  let total: number | undefined;
  const parts: string[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  while (true) {
    signal.throwIfAborted();
    const response = await request(
      `/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}?offset=${offset}`,
      {
        headers: { accept: "application/json" },
        signal,
      },
    );
    const chunk = sessionEntryChunkSchema.parse(await response.json());
    signal.throwIfAborted();
    if (
      chunk.entryId !== entryId ||
      chunk.offset !== offset ||
      (identity !== undefined && identity !== chunk.recordId) ||
      (total !== undefined && total !== chunk.byteLength)
    )
      throw new Error("Native body scope changed.");
    identity = chunk.recordId;
    total = chunk.byteLength;
    if (offset === 0) identified({ recordId: identity, byteLength: total });
    signal.throwIfAborted();
    const bytes = Uint8Array.from(atob(chunk.data), (character) => character.charCodeAt(0));
    const end = offset + bytes.byteLength;
    if (
      !bytes.byteLength ||
      end > total ||
      (chunk.nextOffset ?? total) !== end ||
      (chunk.nextOffset === null) !== (end === total)
    )
      throw new Error("Invalid native body slice.");
    parts.push(decoder.decode(bytes, { stream: chunk.nextOffset !== null }));
    if (chunk.nextOffset === null) break;
    offset = chunk.nextOffset;
  }
  signal.throwIfAborted();
  const entry = piSessionEntrySchema.parse(JSON.parse(parts.join("")) as unknown);
  if (entry.id !== entryId || identity === undefined || total === undefined)
    throw new Error("Native body identity mismatch.");
  return { entry, recordId: identity, byteLength: total };
}
