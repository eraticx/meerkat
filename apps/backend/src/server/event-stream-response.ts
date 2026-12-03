import type { IncomingMessage, ServerResponse } from "node:http";

/** Streams bounded owned frames with heartbeat/backpressure; disconnect always closes the source iterator. */
export async function writeEventStream<T>(
  frames: AsyncIterable<T>,
  request: IncomingMessage,
  response: ServerResponse,
  encode: (frame: T) => string,
): Promise<void> {
  const iterator = frames[Symbol.asyncIterator]();
  const close = () => void iterator.return?.();
  if (request.socket.destroyed || response.destroyed) {
    await iterator.return?.();
    return;
  }
  response.writeHead(200, {
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Content-Type": "text/event-stream; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
  response.flushHeaders();
  const heartbeat = setInterval(() => {
    if (!response.destroyed && !response.writableEnded && !response.writableNeedDrain)
      response.write(": keep-alive\n\n");
  }, 15_000);
  heartbeat.unref();
  request.once("aborted", close);
  response.once("close", close);
  try {
    while (!response.destroyed) {
      const next = await iterator.next();
      if (next.done || response.destroyed) break;
      if (!response.write(encode(next.value))) await waitForDrain(response);
    }
  } catch (error) {
    response.destroy();
    throw error;
  } finally {
    clearInterval(heartbeat);
    request.off("aborted", close);
    response.off("close", close);
    await iterator.return?.();
    if (!response.destroyed) response.end();
  }
}

function waitForDrain(response: ServerResponse): Promise<void> {
  if (response.destroyed || !response.writableNeedDrain) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      response.off("drain", finish);
      response.off("close", finish);
      resolve();
    };
    response.once("drain", finish);
    response.once("close", finish);
  });
}
