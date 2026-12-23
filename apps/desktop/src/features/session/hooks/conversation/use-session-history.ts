import { useRef, useState } from "react";
import { getSessionHistory, MeerkatApiError } from "@meerkat/local-client";
import type { PiSessionEntry, SessionHistory } from "@meerkat/protocol";

import { buildSessionBranch, useSessionStore } from "@/features/session/state/session-store";
import type { SessionDisplayFrame } from "@/features/session/state/session-display-frame";
import {
  buildResponseGroups,
  responseGroupText,
} from "@/features/session/state/session-continuation";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { SessionRuntimeInvocations } from "@/features/session/hooks/runtime/session-runtime-invocations";
import {
  countVisibleHistoryUnits,
  HISTORY_BATCH_MAX_PAGES,
  HISTORY_BATCH_TARGET_VISIBLE_UNITS,
  mergeHistoryPages,
} from "./history-batch";

export interface LoadHistoryOptions {
  /** 限制本次最多连续拉取的后端页数；默认按可见展示块最多批拉至上限。 */
  readonly maxPages?: number;
}

/** 逐页补齐 Custom 工具条目的调用元数据；若游标在读取期间已变化则返回 null 放弃整批。 */
async function readPageInvocations(
  sessionId: string,
  entries: readonly PiSessionEntry[],
  expectedCursor: string,
): Promise<SessionDisplayFrame[] | null> {
  const frames: SessionDisplayFrame[] = [];
  const metadata = new SessionRuntimeInvocations(sessionId, new AbortController().signal);
  try {
    for (const entry of entries) metadata.observe(entry);
    while (metadata.hasWork) {
      if (useSessionStore.getState().views[sessionId]?.historyCursor !== expectedCursor)
        return null;
      const batch = metadata.accept(await metadata.readNext());
      if (useSessionStore.getState().views[sessionId]?.historyCursor !== expectedCursor)
        return null;
      if (batch) frames.push({ event: "runtime_invocations", data: batch });
    }
    return frames;
  } finally {
    metadata.dispose();
  }
}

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
  const pending = useRef<{ sessionId: string; promise: Promise<boolean> } | null>(null);
  const loadPages = async (maxPages: number): Promise<boolean> => {
    const view = sessionId ? useSessionStore.getState().views[sessionId] : null;
    if (!sessionId || !view?.historyCursor || !view.historyLeafId) return false;
    if (view.pendingBodyIds.length) return false;
    if (pending.current?.sessionId === sessionId) return pending.current.promise;
    const { historyCursor: initialCursor, historyLeafId } = view;
    const pageLimit = Math.max(1, maxPages);
    setLoading(true);
    const promise = (async () => {
      let combined: SessionHistory | null = null;
      let cursor: string | null = initialCursor;
      const invocationFrames: SessionDisplayFrame[] = [];
      for (let count = 0; count < pageLimit && cursor !== null; count += 1) {
        if (useSessionStore.getState().views[sessionId]?.historyCursor !== initialCursor)
          return false;
        let page: SessionHistory;
        try {
          page = await getSessionHistory(sessionId, cursor, historyLeafId);
        } catch (error) {
          // 已有连续有效页且非游标失效时，保留已拉到的更早历史并结束本批。
          if (
            combined &&
            !(error instanceof MeerkatApiError && error.code === "SESSION_ENTRY_CURSOR_INVALID")
          )
            break;
          throw error;
        }
        if (useSessionStore.getState().views[sessionId]?.historyCursor !== initialCursor)
          return false;
        if (!page.entries.length || page.nextCursor === cursor) break;
        const merged: SessionHistory | null = combined ? mergeHistoryPages(page, combined) : page;
        if (!merged) break;
        const batches = await readPageInvocations(sessionId, page.entries, initialCursor);
        if (batches === null) return false;
        invocationFrames.push(...batches);
        combined = merged;
        cursor = page.nextCursor;
        if (countVisibleHistoryUnits(combined.entries) >= HISTORY_BATCH_TARGET_VISIBLE_UNITS) break;
      }
      if (!combined) return false;
      const store = useSessionStore.getState();
      const current = store.views[sessionId];
      if (!current || current.historyCursor !== initialCursor) return false;
      const version = current.historyPrependVersion;
      if (invocationFrames.length) store.applyFrames(sessionId, invocationFrames);
      store.prependHistory(sessionId, initialCursor, combined);
      return useSessionStore.getState().views[sessionId]?.historyPrependVersion === version + 1;
    })();
    const request = { sessionId, promise };
    pending.current = request;
    try {
      return await promise;
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setLoading(false);
      }
    }
  };

  /**
   * 拉取更早历史并一次性合并前插；默认按可见展示块批量拉取最多 6 页，避免工具密集页占不满视口。
   * 仅在通过分支校验并合并时返回 true。
   */
  const loadHistory = async (options?: LoadHistoryOptions): Promise<boolean> => {
    try {
      return await loadPages(options?.maxPages ?? HISTORY_BATCH_MAX_PAGES);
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
      return false;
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
        await loadPages(1);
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
