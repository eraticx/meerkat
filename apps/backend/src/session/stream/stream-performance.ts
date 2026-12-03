import type { TelemetryService } from "../../telemetry/service.js";
import type { RuntimeLiveFrame, RuntimeStreamFrame, SessionPerformance } from "@meerkat/protocol";

const performanceReads = new WeakMap<object, Promise<SessionPerformance>>();

/**
 * 原样交付快照与实时帧，随后独立补发统计，避免观测存储阻塞会话首屏。
 * 每条连接最多保留一个源帧、一个统计结果及最新待查询状态；断开立即释放源迭代器。
 */
export function withRuntimePerformance(
  frames: AsyncIterable<RuntimeStreamFrame>,
  sessionId: string,
  traces: TelemetryService,
): AsyncIterable<RuntimeStreamFrame> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = frames[Symbol.asyncIterator]();
      let sourceRead:
        | { ok: true; result: IteratorResult<RuntimeStreamFrame> }
        | { ok: false; error: unknown }
        | undefined;
      let requested: { state: object; scope: Omit<RuntimeLiveFrame, "frame"> } | undefined;
      let performance: RuntimeStreamFrame | undefined;
      let reading = false;
      let refreshing = false;
      let closed = false;
      let waiter: (() => void) | undefined;
      const wake = () => {
        const resolve = waiter;
        waiter = undefined;
        resolve?.();
      };
      return {
        async next(): Promise<IteratorResult<RuntimeStreamFrame>> {
          while (!closed) {
            if (!reading && sourceRead === undefined) {
              reading = true;
              void iterator.next().then(
                (result) => {
                  if (!closed) sourceRead = { ok: true, result };
                  reading = false;
                  wake();
                },
                (error: unknown) => {
                  if (!closed) sourceRead = { ok: false, error };
                  reading = false;
                  wake();
                },
              );
            }
            if (!refreshing && performance === undefined && requested) {
              const { state, scope } = requested;
              requested = undefined;
              refreshing = true;
              let pending = performanceReads.get(state);
              if (!pending) {
                pending = traces.getSessionPerformance(sessionId);
                performanceReads.set(state, pending);
              }
              void pending
                .then((data) => {
                  if (!closed)
                    performance = {
                      event: "live",
                      data: { ...scope, frame: { event: "performance", data } },
                    };
                })
                .catch(() => {
                  // 观测失败不影响正文和实时事件的交付。
                })
                .finally(() => {
                  refreshing = false;
                  wake();
                });
            }
            if (performance) {
              const frame = performance;
              performance = undefined;
              return { done: false, value: frame };
            }
            if (sourceRead) {
              const next = sourceRead;
              sourceRead = undefined;
              if (!next.ok) throw next.error;
              if (next.result.done) return next.result;
              const frame = next.result.value;
              if (frame.event === "session_snapshot" && frame.data.product) {
                requested = {
                  state: frame.data.product,
                  scope: {
                    sessionId,
                    runId: frame.data.activeRun?.id ?? null,
                    toolInvocationId: null,
                    atRecordId: frame.data.latestRecordId,
                  },
                };
              } else if (frame.event === "live" && frame.data.frame.event === "state") {
                const { frame: state, ...scope } = frame.data;
                requested = { state: state.data, scope };
              }
              return next.result;
            }
            await new Promise<void>((resolve) => {
              waiter = resolve;
            });
          }
          return { done: true, value: undefined };
        },
        return() {
          closed = true;
          sourceRead = undefined;
          requested = undefined;
          performance = undefined;
          wake();
          return iterator.return?.() ?? Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
}
