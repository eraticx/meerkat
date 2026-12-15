import { MeerkatApiError } from "./connection.js";

// Native and draft pages each use a 512 KiB budget; product metadata and previews share this bounded frame.
const BLOCK_CHAR_LIMIT = 4 * 1024 * 1024;

interface EventBlock {
  event: string | undefined;
  data: unknown;
  id: string | undefined;
}

/** 按 SSE 空行拆分并限制每块大小；校验失败与可重试的网络断开分开处理。 */
export async function* readEventBlocks(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<EventBlock> {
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
        const frame = parseBlock(block);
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

function parseBlock(block: string): EventBlock | undefined {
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
  if (!event && !data.length && cursor === undefined) return undefined;
  try {
    return { event, data: JSON.parse(data.join("\n")) as unknown, id: cursor };
  } catch {
    throw invalidStream();
  }
}

/** 数据违反事件契约时终止订阅，避免反复重连同一非法事件。 */
export class InvalidRuntimeStreamError extends MeerkatApiError {}

export function invalidStream(): InvalidRuntimeStreamError {
  return new InvalidRuntimeStreamError("INTERNAL_ERROR", "Backend 返回了无效的事件流。");
}

/** 等待重连；取消时立即唤醒调用者停止重试。 */
export function backoff(milliseconds: number, signal: AbortSignal): Promise<void> {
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
