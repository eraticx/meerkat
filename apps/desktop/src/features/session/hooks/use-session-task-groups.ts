import { useEffect, useRef, useState } from "react";
import { getSessionTaskGroup, getSessionTaskGroupPage } from "@meerkat/local-client";
import type { SessionTaskGroup, SessionTaskGroupPage } from "@meerkat/protocol";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

/** 按需加载任务摘要及详情；关闭入口、切换分支或会话后取消旧请求。 */
export function useSessionTaskGroups(sessionId: string | null, open: boolean, changeKey: string) {
  const [page, setPage] = useState<SessionTaskGroupPage | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SessionTaskGroup | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const scope = useRef<{ controller: AbortController; loading: boolean } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const current = { controller, loading: false };
    scope.current = current;
    setPage(null);
    setSelectedId(null);
    setDetail(null);
    setError(null);
    setLoading(false);
    if (sessionId && open) {
      current.loading = true;
      setLoading(true);
      void getSessionTaskGroupPage(sessionId, undefined, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) setPage(result);
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
        })
        .finally(() => {
          current.loading = false;
          if (!controller.signal.aborted) setLoading(false);
        });
    }
    return () => controller.abort();
  }, [sessionId, open, changeKey, reloadVersion]);

  useEffect(() => {
    const controller = new AbortController();
    setDetail(null);
    setLoadingDetail(false);
    if (sessionId && open && selectedId) {
      setLoadingDetail(true);
      setError(null);
      void getSessionTaskGroup(sessionId, selectedId, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) setDetail(result);
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoadingDetail(false);
        });
    }
    return () => controller.abort();
  }, [sessionId, selectedId, open, changeKey, reloadVersion]);

  const loadMore = async () => {
    const current = scope.current;
    const cursor = page?.nextCursor;
    if (
      !sessionId ||
      !open ||
      !cursor ||
      !current ||
      current.loading ||
      current.controller.signal.aborted
    )
      return;
    current.loading = true;
    setLoading(true);
    setError(null);
    try {
      const next = await getSessionTaskGroupPage(sessionId, cursor, current.controller.signal);
      if (current.controller.signal.aborted) return;
      setPage((previous) =>
        previous && previous.leafId === next.leafId
          ? {
              ...next,
              taskGroups: [
                ...new Map(
                  [...previous.taskGroups, ...next.taskGroups].map((group) => [
                    group.groupId,
                    group,
                  ]),
                ).values(),
              ],
            }
          : next,
      );
    } catch (cause) {
      if (!current.controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
    } finally {
      current.loading = false;
      if (!current.controller.signal.aborted) setLoading(false);
    }
  };

  return {
    page,
    detail,
    selectedId,
    setSelectedId,
    loading,
    loadingDetail,
    error,
    loadMore,
    reload: () => setReloadVersion((version) => version + 1),
  };
}
