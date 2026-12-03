import type { SessionDisplayFrame } from "@/features/session/state/session-display-frame";

export interface SessionFrameBatcher {
  /** Queues ordered updates; snapshots flush immediately to establish connection readiness. */
  push: (frame: SessionDisplayFrame) => void;
  /** Commits all queued frames synchronously. */
  flush: () => void;
  /** Drops queued frames when their stream is no longer authoritative. */
  cancel: () => void;
}

/**
 * Batches ordered stream updates into one store publication per animation frame, including structural events.
 * A timer also delivers updates in background windows; scheduled commit errors go to onError.
 * Explicit flushes and snapshot commits remain synchronous and propagate errors to the caller.
 */
export function createSessionFrameBatcher(
  commit: (frames: readonly SessionDisplayFrame[]) => void,
  onError: (cause: unknown) => void,
): SessionFrameBatcher {
  let queued: SessionDisplayFrame[] = [];
  let animationFrameId: number | null = null;
  let timerId: number | null = null;

  const commitQueued = (): void => {
    if (queued.length === 0) return;
    const frames = queued;
    queued = [];
    commit(frames);
  };

  const cancelScheduledFlush = (): void => {
    if (animationFrameId !== null) window.cancelAnimationFrame(animationFrameId);
    if (timerId !== null) window.clearTimeout(timerId);
    animationFrameId = null;
    timerId = null;
  };

  const flush = (): void => {
    cancelScheduledFlush();
    commitQueued();
  };

  const deliver = (): void => {
    try {
      flush();
    } catch (cause) {
      onError(cause);
    }
  };

  return {
    push: (frame) => {
      // Only adjacent drafts supersede one another; message/tool/control boundaries keep their order.
      if (frame.event === "runtime_draft" && queued.at(-1)?.event === "runtime_draft")
        queued[queued.length - 1] = frame;
      else queued.push(frame);
      if (frame.event === "snapshot") {
        flush();
        return;
      }
      animationFrameId ??= window.requestAnimationFrame(deliver);
      timerId ??= window.setTimeout(deliver, 16);
    },
    flush,
    cancel: () => {
      cancelScheduledFlush();
      queued = [];
    },
  };
}
