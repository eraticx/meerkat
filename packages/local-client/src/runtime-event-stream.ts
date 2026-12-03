import { runtimeStreamFrameSchema, type RuntimeStreamFrame } from "@meerkat/protocol";
import { MeerkatApiError, request } from "./connection.js";

// Native and draft pages each use a 512 KiB budget; product metadata and previews share this bounded frame.
const BLOCK_CHAR_LIMIT = 4 * 1024 * 1024;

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
  const query = new URLSearchParams(runScoped ? {} : { protocol: "runtime-v1" });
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
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream"))
    throw invalidStream();
  if (response.headers.get("x-meerkat-runtime-protocol") !== "runtime-v1") {
    await response.body.cancel();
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
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending = (pending + decoder.decode(value, { stream: !done })).replaceAll("\r\n", "\n");
      let boundary: number;
      while ((boundary = pending.indexOf("\n\n")) >= 0) {
        if (boundary > BLOCK_CHAR_LIMIT) throw invalidStream();
        const block = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        const frame = parseBlock(block, runScoped);
        if (frame) yield frame;
      }
      if (pending.length > BLOCK_CHAR_LIMIT) throw invalidStream();
      if (done) {
        if (pending.trim() && !pending.split("\n").every((line) => !line || line.startsWith(":")))
          throw invalidStream();
        break;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* Abort or Backend disconnect already closed the body. */
    }
    reader.releaseLock();
  }
}

function parseBlock(block: string, runScoped: boolean): RuntimeStreamFrame | null {
  let event: string | undefined;
  let cursor: string | undefined;
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "id") cursor = value;
    else if (field === "data") data.push(value);
  }
  if (!event && !data.length && cursor === undefined) return null;
  try {
    const frame = runtimeStreamFrameSchema.parse({
      event,
      data: JSON.parse(data.join("\n")) as unknown,
    });
    const expected =
      frame.event === "committed" ? (runScoped ? frame.data.seq : frame.data.id) : undefined;
    if (cursor !== expected || expected === null) throw invalidStream();
    return frame;
  } catch {
    throw invalidStream();
  }
}

class InvalidRuntimeStreamError extends MeerkatApiError {}

function invalidStream(): InvalidRuntimeStreamError {
  return new InvalidRuntimeStreamError("INTERNAL_ERROR", "Backend 返回了无效的持久事件流。");
}

function backoff(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
}
