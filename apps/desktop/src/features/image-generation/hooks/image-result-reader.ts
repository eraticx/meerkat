import { resolveImageRequestResult, type ImageInvocationReader } from "@meerkat/local-client";
import type { ImageRequestState } from "@meerkat/protocol";

interface PendingRead {
  signal: AbortSignal;
  run: () => Promise<void>;
  reject: (error: unknown) => void;
  abort: () => void;
}

const waiting = new Set<PendingRead>();
let reading = false;
const WAITING_LIMIT = 64;

/** Shares one image-body read across cards/actions; cancelled queued jobs are removed immediately, without a body cache. */
export function readImageRequestResult(
  sessionId: string,
  state: ImageRequestState,
  signal: AbortSignal,
): Promise<ImageRequestState> {
  signal.throwIfAborted();
  if (!state.resultReference) return Promise.resolve(state);
  return enqueueImageRead(signal, () => resolveImageRequestResult(sessionId, state, signal));
}

/** Running batches share the same concurrency/queue budget as final image cards and explicit history actions. */
export function readImageInvocationResult(
  reader: ImageInvocationReader,
  state: ImageRequestState,
  signal: AbortSignal,
  onProgress: () => void,
): Promise<void> {
  return enqueueImageRead(signal, () => reader.read(state, signal, onProgress));
}

function enqueueImageRead<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  if (waiting.size >= WAITING_LIMIT) return Promise.reject(new Error("图片结果读取队列已满。"));
  return new Promise((resolve, reject) => {
    const job: PendingRead = {
      signal,
      reject,
      run: async () => {
        try {
          signal.throwIfAborted();
          resolve(await read());
        } catch (error) {
          reject(error);
        }
      },
      abort: () => {
        if (!waiting.delete(job)) return;
        signal.removeEventListener("abort", job.abort);
        reject(signal.reason);
      },
    };
    waiting.add(job);
    signal.addEventListener("abort", job.abort, { once: true });
    dispatch();
  });
}

function dispatch(): void {
  if (reading) return;
  const job = waiting.values().next().value;
  if (!job) return;
  waiting.delete(job);
  reading = true;
  void job.run().finally(() => {
    job.signal.removeEventListener("abort", job.abort);
    reading = false;
    dispatch();
  });
}
