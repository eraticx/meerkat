import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";

const appendBatches = new WeakMap<SessionManager, <T>(action: () => T) => T>();

/** Groups application-owned native appends into the observer's single synchronous commit boundary. */
export function batchSessionAppends<T>(manager: SessionManager, action: () => T): T {
  const batch = appendBatches.get(manager);
  if (!batch) throw new Error("Session append capture has not been installed.");
  return batch(action);
}

/** Synchronous append ownership; captured state is provisional until commit returns successfully. */
export interface SessionAppendObserverOptions {
  readonly captured?: (entry: SessionEntry) => void;
  readonly committed: (entry: SessionEntry) => void;
  readonly commit: (entries: readonly SessionEntry[]) => readonly SessionEntry[];
  readonly failure: (error: unknown) => void;
  /** Installs attachment/input decorators after the native methods have been observed. */
  readonly decorate?: () => void;
}

/**
 * Captures native appends before decorators can add dependent Entries, preserving physical order.
 * Decorated message methods share one commit boundary; callback failure fences later appends.
 * Returns a cleanup that restores the original public methods after all execution has stopped.
 */
export function observeSessionAppends(
  manager: SessionManager,
  options: SessionAppendObserverOptions,
): () => void {
  let failed = false;
  let depth = 0;
  let before = 0;
  const pending = new Map<string, SessionEntry>();
  const originals = {
    appendMessage: manager.appendMessage,
    appendThinkingLevelChange: manager.appendThinkingLevelChange,
    appendModelChange: manager.appendModelChange,
    appendUsage: manager.appendUsage,
    appendCompaction: manager.appendCompaction,
    appendCustomEntry: manager.appendCustomEntry,
    appendSessionInfo: manager.appendSessionInfo,
    appendCustomMessageEntry: manager.appendCustomMessageEntry,
    appendContextEdit: manager.appendContextEdit,
    appendLabelChange: manager.appendLabelChange,
    branchWithSummary: manager.branchWithSummary,
  };
  const boundary = <T>(action: () => T, capture?: (value: T) => SessionEntry): T => {
    if (failed) throw new Error("Session persistence is unavailable.");
    const outer = depth === 0;
    if (outer) before = manager.getEntryCount();
    depth += 1;
    try {
      const result = action();
      if (capture) {
        const entry = capture(result);
        if (!pending.has(entry.id)) {
          pending.set(entry.id, structuredClone(entry));
          options.captured?.(entry);
        }
      }
      depth -= 1;
      if (outer) {
        if (manager.getEntryCount() - before !== pending.size)
          throw new Error("Pi appended entries outside the captured public boundary.");
        const entries = [...pending.values()];
        const committed = entries.length ? options.commit(entries) : [];
        pending.clear();
        for (const appended of committed) {
          const live = manager.getEntry(appended.id);
          if (!live) throw new Error("Committed Session Entry is unavailable in Pi.");
          options.committed(live);
        }
      }
      return result;
    } catch (error) {
      if (depth > 0) depth -= 1;
      if (!failed) {
        failed = true;
        options.failure(error);
      }
      throw error;
    }
  };
  const append = <T extends string | SessionEntry>(action: () => T): T =>
    boundary(action, (result) => {
      const entry = manager.getEntry(typeof result === "string" ? result : result.id);
      if (!entry) throw new Error("Appended Session Entry is unavailable.");
      return entry;
    });
  manager.appendMessage = (...args) => append(() => originals.appendMessage.apply(manager, args));
  manager.appendThinkingLevelChange = (...args) =>
    append(() => originals.appendThinkingLevelChange.apply(manager, args));
  manager.appendModelChange = (...args) =>
    append(() => originals.appendModelChange.apply(manager, args));
  manager.appendUsage = (...args) => append(() => originals.appendUsage.apply(manager, args));
  manager.appendCompaction = (...args) =>
    append(() => originals.appendCompaction.apply(manager, args));
  manager.appendCustomEntry = (...args) =>
    append(() => originals.appendCustomEntry.apply(manager, args));
  manager.appendSessionInfo = (...args) =>
    append(() => originals.appendSessionInfo.apply(manager, args));
  manager.appendCustomMessageEntry = (...args) =>
    append(() => originals.appendCustomMessageEntry.apply(manager, args));
  manager.appendContextEdit = (...args) =>
    append(() => originals.appendContextEdit.apply(manager, args));
  manager.appendLabelChange = (...args) =>
    append(() => originals.appendLabelChange.apply(manager, args));
  manager.branchWithSummary = (...args) =>
    append(() => originals.branchWithSummary.apply(manager, args));
  try {
    options.decorate?.();
    const message = manager.appendMessage;
    manager.appendMessage = (...args) => boundary(() => message.apply(manager, args));
    const custom = manager.appendCustomMessageEntry;
    manager.appendCustomMessageEntry = (...args) => boundary(() => custom.apply(manager, args));
    appendBatches.set(manager, boundary);
  } catch (error) {
    Object.assign(manager, originals);
    throw error;
  }
  return () => {
    appendBatches.delete(manager);
    Object.assign(manager, originals);
    pending.clear();
  };
}
