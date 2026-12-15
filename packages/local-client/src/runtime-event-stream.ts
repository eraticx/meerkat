import { runtimeStreamFrameSchema, type RuntimeStreamFrame } from "@meerkat/protocol";
import { MeerkatApiError, request } from "./connection.js";

import {
  backoff,
  invalidStream,
  InvalidRuntimeStreamError,
  readEventBlocks,
} from "./event-stream.js";

export interface RuntimeStreamOptions {
  /** Omit for Session record IDs; provide a Run identity for Run-local sequences. */
  runId?: string;
  /** Omit to start at the snapshot watermark; explicit zero replays from the beginning. */
  after?: string;
  signal: AbortSignal;
}

/** Opens one cursor-scoped durable stream; preview frames do not acknowledge persisted events. */
export async function* streamRuntimeEvents(
  sessionId: string,
  options: RuntimeStreamOptions,
): AsyncGenerator<RuntimeStreamFrame, void, void> {
  const base = `/api/sessions/${encodeURIComponent(sessionId)}`;
  const runScoped = options.runId !== undefined;
  const query = new URLSearchParams();
  if (options.after !== undefined) query.set(runScoped ? "afterSeq" : "afterId", options.after);
  const suffix = query.toString();
  const path =
    options.runId !== undefined
      ? `${base}/runs/${encodeURIComponent(options.runId)}/events`
      : `${base}/events`;
  const response = await request(`${path}${suffix ? `?${suffix}` : ""}`, {
    signal: options.signal,
    headers: { accept: "text/event-stream" },
  });
  if (
    !response.body ||
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
      "text/event-stream"
  ) {
    await response.body?.cancel();
    throw invalidStream();
  }
  let initial = true;
  for await (const frame of decodeRuntimeEventStream(response.body, runScoped)) {
    const snapshot = frame.event === "run_snapshot" || frame.event === "session_snapshot";
    if (snapshot !== initial) throw invalidStream();
    initial = false;
    const identity = frame.event === "run_snapshot" ? frame.data.run : frame.data;
    if (frame.event === "committed" || frame.event === "preview" || frame.event === "live") {
      if (frame.data.sessionId !== sessionId || (runScoped && frame.data.runId !== options.runId))
        throw invalidStream();
    } else if (
      (frame.event === "run_snapshot") !== runScoped ||
      !("sessionId" in identity) ||
      identity.sessionId !== sessionId ||
      (frame.event === "run_snapshot" && frame.data.run.id !== options.runId)
    ) {
      throw invalidStream();
    }
    yield frame;
  }
  if (initial) throw invalidStream();
}

/** Reconnects from the last delivered committed cursor; initial snapshot watermarks establish only the baseline. */
export async function* watchRuntimeEvents(
  sessionId: string,
  options: RuntimeStreamOptions,
): AsyncGenerator<RuntimeStreamFrame, void, void> {
  let cursor = options.after;
  let failedAttempts = 0;
  while (!options.signal.aborted) {
    const connectedAt = Date.now();
    try {
      for await (const frame of streamRuntimeEvents(sessionId, {
        ...options,
        ...(cursor === undefined ? {} : { after: cursor }),
      })) {
        if (frame.event === "committed" || frame.event === "preview" || frame.event === "live")
          failedAttempts = 0;
        if (frame.event === "committed") {
          const next = options.runId === undefined ? frame.data.id : frame.data.seq;
          if (next === null || (cursor !== undefined && BigInt(next) <= BigInt(cursor)))
            throw invalidStream();
          cursor = next;
        } else if (
          cursor === undefined &&
          (frame.event === "run_snapshot" || frame.event === "session_snapshot")
        ) {
          cursor =
            (frame.event === "run_snapshot"
              ? frame.data.latestEventSeq
              : frame.data.latestRecordId) ?? "0";
        }
        yield frame;
      }
      if (!options.signal.aborted) throw new Error("Runtime event stream ended.");
    } catch (error) {
      if (options.signal.aborted) return;
      if (error instanceof InvalidRuntimeStreamError) throw error;
      if (
        error instanceof MeerkatApiError &&
        [
          "SESSION_NOT_FOUND",
          "RUN_NOT_FOUND",
          "EVENT_CURSOR_INVALID",
          "RUN_CURSOR_INVALID",
          "STORAGE_CONSISTENCY_ERROR",
        ].includes(error.code)
      )
        throw error;
      if (Date.now() - connectedAt > 15_000) failedAttempts = 0;
      failedAttempts = Math.min(failedAttempts + 1, 6);
      await backoff(Math.min(250 * 2 ** (failedAttempts - 1), 5_000), options.signal);
    }
  }
}

/** Decodes bounded UTF-8/CRLF SSE blocks and verifies each committed SSE ID against its envelope. */
export async function* decodeRuntimeEventStream(
  stream: ReadableStream<Uint8Array>,
  runScoped: boolean,
): AsyncGenerator<RuntimeStreamFrame, void, void> {
  for await (const { event, data, id } of readEventBlocks(stream)) {
    const result = runtimeStreamFrameSchema.safeParse({ event, data });
    if (!result.success) throw invalidStream();
    const frame = result.data;
    const expected =
      frame.event === "committed" ? (runScoped ? frame.data.seq : frame.data.id) : undefined;
    if (id !== expected || expected === null) throw invalidStream();
    yield frame;
  }
}
