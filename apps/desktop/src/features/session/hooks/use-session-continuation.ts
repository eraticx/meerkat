import { useRef, useState } from "react";
import { continueSession } from "@meerkat/local-client";
import { useSessionStore } from "@/features/session/state/session-store";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

/** 只提交续写令牌，保留输入框/附件；失败后通过权威 snapshot 恢复状态，绝不重发。 */
export function useSessionContinuation(
  sessionId: string | null,
  refreshSnapshot: (id: string) => Promise<void>,
  setError: (error: string | null) => void,
) {
  const pending = useRef<string | null>(null);
  const [continuingSessionId, setContinuingSessionId] = useState<string | null>(null);
  const continueResponse = async (entryId: string): Promise<void> => {
    if (!sessionId || pending.current || useSessionStore.getState().views[sessionId]?.isActive)
      return;
    pending.current = sessionId;
    setContinuingSessionId(sessionId);
    useSessionStore.getState().setActive(sessionId, true);
    setError(null);
    try {
      const { continuationEntryId, run } = await continueSession(sessionId, { entryId });
      useSessionStore.getState().rememberAcceptedRun(sessionId, run);
      if (
        !useSessionStore
          .getState()
          .views[sessionId]?.entries.some(({ id }) => id === continuationEntryId)
      )
        await refreshSnapshot(sessionId);
    } catch (error) {
      setError(chatWorkspaceErrorMessage(error));
      await refreshSnapshot(sessionId).catch((cause: unknown) =>
        setError(chatWorkspaceErrorMessage(cause)),
      );
    } finally {
      pending.current = null;
      setContinuingSessionId(null);
    }
  };
  return {
    continueResponse,
    isContinuing: continuingSessionId !== null && continuingSessionId === sessionId,
  };
}
