import {
  imageInvocationReferenceSchema,
  imageInvocationInput,
  imageInvocationChildResult,
  imageInvocationItem,
  imageItemsMatchSummary,
  imageRequestWithInput,
  type ImageBatchInput,
  type ImageInvocationReference,
  type ImageItem,
  type ImageRequestState,
  type SessionEntryReference,
} from "@meerkat/protocol";
import { getReferencedSessionEntry } from "./session-entry-reader.js";

/** Stable reader identity excludes mutable call status, children and control watermarks. */
export function imageInvocationReaderKey(reference: ImageInvocationReference): string {
  const parent = reference.parent;
  return JSON.stringify([
    parent.sessionId,
    parent.runId,
    parent.id,
    parent.messageId,
    parent.toolCallId,
    parent.toolName,
    parent.parentInvocationId,
    reference.input,
  ]);
}

/**
 * Owns one running batch's frozen input and at most four decoded child items, never complete native Entries.
 * Dispose by dropping the instance on request/input changes; read() must not be called concurrently.
 */
export class ImageInvocationReader {
  private readonly key: string;
  private input: ImageBatchInput | null = null;
  private readonly children = new Map<
    string,
    { reference: SessionEntryReference; item: ImageItem | null }
  >();
  private reading = false;

  public constructor(
    private readonly sessionId: string,
    reference: ImageInvocationReference,
  ) {
    const checked = imageInvocationReferenceSchema.parse(reference);
    if (checked.parent.sessionId !== sessionId)
      throw new Error("Image invocation reader Session mismatch.");
    this.key = imageInvocationReaderKey(checked);
  }

  /** Applies cached canonical items to the latest control preview; missing bodies retain their committed state. */
  public project(state: ImageRequestState): ImageRequestState {
    const reference = this.check(state);
    if (!this.input || !state.request) return state;
    const items = state.items.map((preview, index) => {
      const child = reference.children[index];
      if (!child?.result) return preview;
      const cached = this.cached(child.call.id, child.result);
      return cached
        ? cached.item
          ? { ...cached.item, itemIndex: index }
          : imageInvocationItem(index, child.call.status, null)
        : preview;
    });
    if (
      !this.pendingItems(state).length &&
      !imageItemsMatchSummary(this.input.count, items, state.summary)
    )
      throw new Error("Image invocation canonical items do not match the pinned summary.");
    return { ...state, request: imageRequestWithInput(this.input, state.request), items };
  }

  /** Lists committed child results whose canonical details have not yet loaded; these are not generating items. */
  public pendingItems(state: ImageRequestState): number[] {
    return this.check(state).children.flatMap((child, index) =>
      child.result && !this.cached(child.call.id, child.result) ? [index] : [],
    );
  }

  /** Includes the frozen input even before the first child has produced a result. */
  public needsRead(state: ImageRequestState): boolean {
    return !this.input || this.pendingItems(state).length > 0;
  }

  /**
   * Reads only missing immutable bodies in order and signals each available item.
   * Cancellation stops this read; already accepted canonical items remain usable for subsequent previews.
   */
  public async read(
    state: ImageRequestState,
    signal: AbortSignal,
    onProgress?: () => void,
  ): Promise<void> {
    signal.throwIfAborted();
    if (this.reading) throw new Error("Image invocation reader already has an active read.");
    const reference = this.check(state);
    this.reading = true;
    try {
      if (!this.input) {
        const entry = await getReferencedSessionEntry(reference.input.entry, signal);
        signal.throwIfAborted();
        const input = imageInvocationInput(reference, entry);
        if (input.count !== state.summary.plannedItemCount)
          throw new Error("Image batch input count mismatch.");
        this.input = input;
        onProgress?.();
      }
      for (const child of reference.children) {
        if (!child.result || this.cached(child.call.id, child.result)) continue;
        const entry = await getReferencedSessionEntry(child.result, signal);
        signal.throwIfAborted();
        const result = imageInvocationChildResult(reference, child, entry, this.input);
        if (this.children.size >= 4)
          throw new Error("Image batch reader exceeded its child limit.");
        this.children.set(child.call.id, { reference: child.result, item: result?.item ?? null });
        onProgress?.();
      }
      this.project(state);
    } finally {
      this.reading = false;
    }
  }

  private check(state: ImageRequestState): ImageInvocationReference {
    const reference = imageInvocationReferenceSchema.parse(state.invocationReference);
    if (
      imageInvocationReaderKey(reference) !== this.key ||
      reference.parent.sessionId !== this.sessionId ||
      state.originSessionId !== this.sessionId ||
      state.userEntryId !== reference.parent.runId ||
      state.toolCallId !== reference.parent.toolCallId ||
      state.phase !== "running" ||
      state.acceptance !== "accepted" ||
      !state.request ||
      state.request.requestId !== state.requestId ||
      state.items.length !== state.summary.plannedItemCount ||
      state.items.some((item, index) => item.itemIndex !== index)
    )
      throw new Error("Image invocation preview is outside the pinned reader scope.");
    if (this.input && this.input.count !== state.summary.plannedItemCount)
      throw new Error("Image invocation planned count changed.");
    return reference;
  }

  private cached(id: string, reference: SessionEntryReference) {
    const cached = this.children.get(id);
    if (cached && JSON.stringify(cached.reference) !== JSON.stringify(reference))
      throw new Error("Image invocation committed result identity changed.");
    return cached;
  }
}
