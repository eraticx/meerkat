import { useEffect, useRef, useState } from "react";
import { listSessionTraces } from "@meerkat/local-client";
import type { ListSessionTracesResponse } from "@meerkat/protocol";

/** 执行记录独立查询与分页，活动会话轮询不重置已经展开的历史页。 */
export function useSessionTraces(sessionId: string | null, enabled: boolean, active: boolean) {
  const [data, setData] = useState<{ sessionId: string; page: ListSessionTracesResponse } | null>(
    null,
  );
  const [loading, setLoading] = useState(false),
    [error, setError] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false),
    [revision, setRevision] = useState(0);
  const controllerRef = useRef<AbortController | null>(null),
    historyPending = useRef(false);

  useEffect(() => {
    if (!enabled || !sessionId) {
      setData(null);
      setLoading(false);
      setLoadingHistory(false);
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    let pending = false;
    const refresh = () => {
      if (pending) return;
      pending = true;
      setLoading(true);
      setError(false);
      void listSessionTraces(sessionId, controller.signal)
        .then((page) => {
          if (controller.signal.aborted) return;
          setData((current) => {
            if (
              current?.sessionId !== sessionId ||
              current.page.traces.length <= 20 ||
              !page.nextCursor
            )
              return { sessionId, page };
            const ids = new Set(page.traces.map((trace) => trace.traceId));
            const oldest = page.traces.at(-1)?.startTime ?? "";
            return {
              sessionId,
              page: {
                ...page,
                nextCursor: current.page.nextCursor,
                traces: [
                  ...page.traces,
                  ...current.page.traces.filter(
                    (trace) => !ids.has(trace.traceId) && trace.startTime <= oldest,
                  ),
                ],
              },
            };
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        })
        .finally(() => {
          pending = false;
          if (!controller.signal.aborted) setLoading(false);
        });
    };
    refresh();
    const timer = active ? window.setInterval(refresh, 2500) : null;
    return () => {
      controller.abort();
      if (timer !== null) window.clearInterval(timer);
    };
  }, [sessionId, enabled, active, revision]);

  const page = data?.sessionId === sessionId ? data.page : null;
  const loadHistory = async () => {
    const controller = controllerRef.current;
    if (
      !sessionId ||
      !page?.nextCursor ||
      historyPending.current ||
      !controller ||
      controller.signal.aborted
    )
      return;
    historyPending.current = true;
    setLoadingHistory(true);
    setError(false);
    try {
      const next = await listSessionTraces(sessionId, controller.signal, page.nextCursor);
      if (!controller.signal.aborted)
        setData((current) => {
          if (current?.sessionId !== sessionId) return current;
          const ids = new Set(current.page.traces.map((trace) => trace.traceId));
          return {
            sessionId,
            page: {
              ...next,
              traces: [
                ...current.page.traces,
                ...next.traces.filter((trace) => !ids.has(trace.traceId)),
              ],
            },
          };
        });
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      historyPending.current = false;
      setLoadingHistory(false);
    }
  };
  return {
    page,
    loading,
    error,
    loadingHistory,
    loadHistory,
    refresh: () => {
      setData(null);
      setRevision((value) => value + 1);
    },
  };
}
