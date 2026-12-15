import { sessionOverviewFrameSchema, type SessionOverviewFrame } from "@meerkat/protocol";
import { getMeerkatConnectionScope, MeerkatApiError, request } from "./connection.js";
import {
  backoff,
  InvalidRuntimeStreamError,
  invalidStream,
  readEventBlocks,
} from "./event-stream.js";

/** 每次重连取业务端已确认的水位；失联时立即作废上一代预取及未完成的摘要。 */
interface OverviewOptions {
  signal: AbortSignal;
  getCursor: () => string | null;
  onDisconnect: () => void;
}

/** 订阅跨会话轻量概览。取消会终止读流和退避；格式或水位错误直接向调用方报告。 */
export async function* watchSessionOverview(
  options: OverviewOptions,
): AsyncGenerator<SessionOverviewFrame> {
  let failures = 0;
  while (!options.signal.aborted) {
    const started = Date.now();
    try {
      const signal = AbortSignal.any([options.signal, getMeerkatConnectionScope()]);
      const after = options.getCursor();
      const suffix = after === null ? "" : "?afterId=" + encodeURIComponent(after);
      const response = await request("/api/sessions/overview-events" + suffix, {
        signal,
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
      let index = 0;
      let ready = false;
      let cursor: string | undefined;
      for await (const { event, data, id } of readEventBlocks(response.body)) {
        signal.throwIfAborted();
        const result = sessionOverviewFrameSchema.safeParse({ event, data });
        if (!result.success || id !== undefined) throw invalidStream();
        const frame = result.data;
        if (frame.event === "overview.snapshot") {
          if (
            ready ||
            (index === 0 &&
              after !== null &&
              BigInt(frame.data.notificationCursor) > BigInt(after)) ||
            frame.data.index !== index++ ||
            (cursor !== undefined && cursor !== frame.data.notificationCursor) ||
            (!frame.data.done && !frame.data.sessions.length)
          )
            throw invalidStream();
          cursor = frame.data.notificationCursor;
          ready = frame.data.done;
        } else {
          if (!ready || cursor === undefined) throw invalidStream();
          if (frame.event === "notifications.page") {
            const page = frame.data;
            let last = BigInt(cursor);
            for (const notification of page.notifications) {
              if (BigInt(notification.id) <= last) throw invalidStream();
              last = BigInt(notification.id);
            }
            if (
              BigInt(page.cursor) < last ||
              (page.hasMore && (!page.notifications.length || page.cursor !== last.toString()))
            )
              throw invalidStream();
            cursor = page.cursor;
          }
        }
        yield frame;
      }
      if (!index) throw invalidStream();
    } catch (error) {
      if (options.signal.aborted) return;
      if (
        error instanceof InvalidRuntimeStreamError ||
        (error instanceof MeerkatApiError && error.code === "EVENT_CURSOR_INVALID")
      )
        throw error;
    } finally {
      options.onDisconnect();
    }
    if (Date.now() - started > 15_000) failures = 0;
    await backoff(Math.min(250 * 2 ** Math.min(failures++, 5), 5_000), options.signal);
  }
}
