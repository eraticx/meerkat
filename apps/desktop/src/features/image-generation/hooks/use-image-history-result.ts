import { useEffect, useRef } from "react";
import type { ImageRequestState } from "@meerkat/protocol";
import { useSessionStore } from "@/features/session/state/session-store";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { useEventCallback } from "@/hooks/use-event-callback";
import { readImageRequestResult } from "./image-result-reader";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

/** Resolves frozen history for an explicit action; cancellation or changed workspace returns null without submitting. */
export function useImageHistoryResult(workspace: SessionWorkspace) {
  const current = useEventCallback(() => workspace);
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
    },
    [workspace.selectedSessionId, workspace.navigationEpoch],
  );

  return async (state: ImageRequestState): Promise<ImageRequestState | null> => {
    const input = current();
    const sessionId = input.selectedSessionId;
    const epoch = input.getNavigationEpoch();
    const leaf = input.view?.leafId;
    if (!sessionId) return null;
    pending.current?.abort();
    const abort = new AbortController();
    pending.current = abort;
    const valid = () => {
      const latest = current();
      const view = useSessionStore.getState().views[sessionId];
      if (!view) return false;
      return (
        latest.getNavigationEpoch() === epoch &&
        useSessionStore.getState().selectedSessionId === sessionId &&
        view.leafId === leaf &&
        !view.isActive &&
        view.steering.length === 0 &&
        view.followUp.length === 0 &&
        !latest.isMutating &&
        latest.mode !== "plan"
      );
    };
    const unsubscribe = useSessionStore.subscribe(() => {
      if (!valid()) abort.abort();
    });
    try {
      if (!valid()) return null;
      const resolved = await readImageRequestResult(sessionId, state, abort.signal);
      if (abort.signal.aborted || !valid()) return null;
      return resolved;
    } catch (error) {
      if (
        !abort.signal.aborted &&
        current().getNavigationEpoch() === epoch &&
        useSessionStore.getState().selectedSessionId === sessionId
      )
        current().setError(chatWorkspaceErrorMessage(error));
      return null;
    } finally {
      unsubscribe();
      if (pending.current === abort) pending.current = null;
    }
  };
}
