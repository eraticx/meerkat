import { useState } from "react";
import { updateSession } from "@meerkat/local-client";
import type { Session } from "@meerkat/protocol";
import { useSessionStore } from "@/features/session/state/session-store";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

interface SessionWorktreeOptions {
  readonly session: Session | null;
  readonly isMutating: boolean;
  readonly isBusy: boolean;
  readonly navigationToken: { readonly current: number };
  readonly setIsMutating: (value: boolean) => void;
  readonly setError: (message: string | null) => void;
  readonly connect: (sessionId: string) => Promise<void>;
}

/** Keeps draft selection separate from authoritative Session bindings and protects async navigation. */
export function useSessionWorktree({
  session,
  isMutating,
  isBusy,
  navigationToken,
  setIsMutating,
  setError,
  connect,
}: SessionWorktreeOptions) {
  const [draftPath, setDraftPath] = useState<string | null>(null);
  const changeWorktree = async (path: string | null): Promise<void> => {
    if (isMutating || isBusy) throw new Error("请等待会话空闲后切换工作位置。");
    if (!session) {
      setDraftPath(path);
      return;
    }
    const token = navigationToken.current;
    setIsMutating(true);
    setError(null);
    try {
      const updated = await updateSession(session.sessionId, { workDirectory: path });
      const store = useSessionStore.getState();
      store.upsertSession(updated);
      if (navigationToken.current === token && store.selectedSessionId === session.sessionId)
        await connect(session.sessionId);
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
      throw cause;
    } finally {
      setIsMutating(false);
    }
  };
  return {
    worktreePath: session ? session.workDirectory : draftPath,
    changeWorktree,
    resetWorktree: () => setDraftPath(null),
  };
}
