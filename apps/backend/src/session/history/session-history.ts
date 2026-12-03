import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";

interface SessionHistory {
  readonly storage: SessionRuntimeStorage;
  readonly identities: ReadonlySet<string>;
  excludedIds: ReadonlySet<string>;
}

const histories = new WeakMap<SessionManager, SessionHistory>();

/** Associates an official in-memory Manager with canonical reads; identity-only nodes never escape as history. */
export function bindSessionHistory(
  manager: SessionManager,
  storage: SessionRuntimeStorage,
  identities: ReadonlySet<string>,
  excludedIds: ReadonlySet<string> = new Set(),
): void {
  histories.set(manager, { storage, identities, excludedIds });
}

/** Releases a prepared cut's exclusions after its SQLite transaction has committed. */
export function acceptHistoryReplacement(manager: SessionManager): void {
  const history = histories.get(manager);
  if (history) history.excludedIds = new Set();
}

/** Returns resident bodies and pending appends, excluding runtime-only ancestry/ID reservation nodes. */
export function runtimeEntries(manager: SessionManager): SessionEntry[] {
  const history = histories.get(manager);
  return manager.getEntries().filter((entry) => !history?.identities.has(entry.id));
}

/** Returns the active resident compaction window without loading archived message bodies. */
export function runtimeBranch(manager: SessionManager): SessionEntry[] {
  const history = histories.get(manager);
  const branch = manager.getBranch().filter((entry) => !history?.identities.has(entry.id));
  const compaction = branch.findLast((entry) => entry.type === "compaction");
  if (!compaction) return branch;
  const start = branch.findIndex((entry) => entry.id === compaction.firstKeptEntryId);
  return start < 0 ? branch : branch.slice(start);
}

/** Reads one canonical Entry, falling back to a live pending body; never returns an identity-only node. */
export function sessionEntry(manager: SessionManager, id: string): SessionEntry | undefined {
  const history = histories.get(manager);
  if (history?.excludedIds.has(id)) return undefined;
  const resident = manager.getEntry(id);
  return resident && !history?.identities.has(id)
    ? resident
    : (history?.storage.getEntry(manager.getSessionId(), id) ?? undefined);
}

/** Streams full canonical history plus pending appends, without retaining archived bodies in the Manager. */
export function* sessionEntries(manager: SessionManager): Generator<SessionEntry> {
  const history = histories.get(manager);
  if (!history) {
    yield* manager.getEntries();
    return;
  }
  const pending = new Map(runtimeEntries(manager).map((entry) => [entry.id, entry]));
  for (const entry of history.storage.iterateEntries(manager.getSessionId())) {
    pending.delete(entry.id);
    if (!history.excludedIds.has(entry.id)) yield entry;
  }
  yield* pending.values();
}

/** Streams a canonical branch in root-to-leaf order, including its not-yet-committed resident suffix. */
export function* sessionBranch(manager: SessionManager): Generator<SessionEntry> {
  const history = histories.get(manager);
  if (!history) {
    yield* manager.getBranch();
    return;
  }
  const sessionId = manager.getSessionId();
  const pending: SessionEntry[] = [];
  let cursor = manager.getLeafId();
  while (cursor && !history.storage.getEntry(sessionId, cursor)) {
    const entry = sessionEntry(manager, cursor);
    if (!entry) throw new Error("Runtime branch is incomplete.");
    pending.push(entry);
    cursor = entry.parentId;
  }
  for (const entry of history.storage.iterateBranch(sessionId, cursor)) {
    if (history.excludedIds.has(entry.id))
      throw new Error("Runtime branch crosses an excluded turn.");
    yield entry;
  }
  yield* pending.reverse();
}

/** Materializes the canonical tree only for explicit inspection; archived bodies never enter the live Manager. */
export function sessionTree(manager: SessionManager): ReturnType<SessionManager["getTree"]> {
  const header = manager.getHeader();
  if (!header) throw new Error("Session tree requires its original header.");
  return SessionManager.inMemory(manager.getCwd(), { id: header.id }, [
    header,
    ...sessionEntries(manager),
  ]).getTree();
}
