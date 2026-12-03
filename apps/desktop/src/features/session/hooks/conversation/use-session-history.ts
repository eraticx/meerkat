import { useRef, useState } from "react";
import { getSessionHistory, MeerkatApiError } from "@meerkat/local-client";

import { buildSessionBranch, useSessionStore } from "@/features/session/state/session-store";
import {
  buildResponseGroups,
  responseGroupText,
} from "@/features/session/state/session-continuation";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { SessionRuntimeInvocations } from "@/features/session/hooks/runtime/session-runtime-invocations";

/** Loads older history without replacing live messages or applying stale pages after navigation. */
export function useSessionHistory(
  sessionId: string | null,
  setError: (error: string) => void,
  refreshSnapshot: (sessionId: string) => Promise<void>,
) {
  const [isLoadingHistory, setLoading] = useState(false);
  const pendingBodies = useSessionStore((state) =>
    sessionId ? (state.views[sessionId]?.pendingBodyIds.length ?? 0) > 0 : false,
  );
  const pending = useRef<{ sessionId: string; promise: Promise<void> } | null>(null);
  const loadPage = async (): Promise<void> => {
    const view = sessionId ? useSessionStore.getState().views[sessionId] : null;
    if (!sessionId || !view?.historyCursor || !view.historyLeafId) return;
    if (view.pendingBodyIds.length) return;
    if (pending.current?.sessionId === sessionId) return pending.current.promise;
    const { historyCursor, historyLeafId } = view;
    setLoading(true);
    const promise = (async () => {
      const page = await getSessionHistory(sessionId, historyCursor, historyLeafId);
      {
        const metadata = new SessionRuntimeInvocations(sessionId, new AbortController().signal);
        try {
          for (const entry of page.entries) metadata.observe(entry);
          while (metadata.hasWork) {
            if (useSessionStore.getState().views[sessionId]?.historyCursor !== historyCursor)
              return;
            const batch = metadata.accept(await metadata.readNext());
            if (
              batch &&
              useSessionStore.getState().views[sessionId]?.historyCursor === historyCursor
            )
              useSessionStore
                .getState()
                .applyFrame(sessionId, { event: "runtime_invocations", data: batch });
          }
        } finally {
          metadata.dispose();
        }
      }
      useSessionStore.getState().prependHistory(sessionId, historyCursor, page);
    })();
    const request = { sessionId, promise };
    pending.current = request;
    try {
      await promise;
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setLoading(false);
      }
    }
  };
  const loadHistory = async (): Promise<void> => {
    try {
      await loadPage();
    } catch (error) {
      if (
        sessionId &&
        error instanceof MeerkatApiError &&
        error.code === "SESSION_ENTRY_CURSOR_INVALID"
      ) {
        await refreshSnapshot(sessionId).catch((cause: unknown) =>
          setError(chatWorkspaceErrorMessage(cause)),
        );
      } else setError(chatWorkspaceErrorMessage(error));
    }
  };

  /** 补到稳定组根再复制；导航、补页失败或组缺失时不返回部分文本。 */
  const copyResponse = async (rootEntryId: string): Promise<void> => {
    if (!sessionId) return;
    try {
      const initial = useSessionStore.getState().views[sessionId];
      if (!initial) throw new Error("会话尚未加载。");
      if (initial.pendingBodyIds.length) throw new Error("完整消息仍在加载，请稍后复制。");
      while (true) {
        const view = useSessionStore.getState().views[sessionId];
        const branch = buildSessionBranch(view?.entries ?? [], view?.leafId ?? null);
        if (
          useSessionStore.getState().selectedSessionId !== sessionId ||
          !view ||
          !branch.some(({ id }) => id === initial.leafId)
        )
          throw new Error("会话分支已变化，请重新复制。");
        if (view.pendingBodyIds.length) throw new Error("完整消息仍在加载，请稍后复制。");
        const group = buildResponseGroups(branch, view.leadingContinuation, null).find(
          ({ id }) => id === rootEntryId,
        );
        if (!group) throw new Error("回复已变化，请重新复制。");
        if (!group.incomplete) {
          await navigator.clipboard.writeText(responseGroupText(group));
          return;
        }
        if (!view.historyCursor) throw new Error("无法加载完整回复。");
        await loadPage();
        if (useSessionStore.getState().views[sessionId]?.historyCursor === view.historyCursor)
          throw new Error("历史记录已变化，请重新复制。");
      }
    } catch (error) {
      if (error instanceof MeerkatApiError && error.code === "SESSION_ENTRY_CURSOR_INVALID")
        await refreshSnapshot(sessionId).catch((cause: unknown) =>
          setError(chatWorkspaceErrorMessage(cause)),
        );
      setError(chatWorkspaceErrorMessage(error));
      throw error;
    }
  };
  return { isLoadingHistory: isLoadingHistory || pendingBodies, loadHistory, copyResponse };
}
