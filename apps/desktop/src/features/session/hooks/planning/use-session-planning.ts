import { useRef, useState } from "react";
import { setSessionMode } from "@meerkat/local-client";
import type { SessionMode } from "@meerkat/protocol";
import { useSessionStore, type SessionView } from "@/features/session/state/session-store";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { useSessionPlans } from "./use-session-plans";

/** 模式切换依赖当前会话快照和共用输入状态。 */
interface SessionPlanningOptions {
  sessionId: string | null;
  view: SessionView | null;
  isMutating: boolean;
  setIsMutating: (value: boolean) => void;
  refreshSnapshot: (id: string) => Promise<void>;
  setError: (error: string | null) => void;
}

/** 管理空白会话的初始模式及后端模式切换；请求失败时刷新快照恢复状态。 */
export function useSessionPlanning(options: SessionPlanningOptions) {
  const { sessionId, view, isMutating, setIsMutating, refreshSnapshot, setError } = options;
  const plans = useSessionPlans(options);
  const [blankMode, setBlankMode] = useState<SessionMode>("normal");
  const pending = useRef(false);
  const mode = sessionId ? (view?.mode ?? "normal") : blankMode;

  /** 仅空闲时切换；空白会话的选择随首次 createSession 提交给 Backend。 */
  const changeMode = async (nextMode: SessionMode): Promise<void> => {
    if (pending.current || isMutating || view?.isActive) return;
    if (nextMode === mode) return;
    if (sessionId && !view?.isConnected) return;
    if (!sessionId) {
      setBlankMode(nextMode);
      return;
    }
    pending.current = true;
    setIsMutating(true);
    setError(null);
    try {
      await setSessionMode(sessionId, { mode: nextMode });
      // 已连接会话由后端 SSE 的 state 与 entry_reference 帧同步模式，避免断开重连引发闪动。
      if (!useSessionStore.getState().views[sessionId]?.isConnected) {
        await refreshSnapshot(sessionId);
      }
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
      await refreshSnapshot(sessionId).catch(() => undefined);
    } finally {
      pending.current = false;
      setIsMutating(false);
    }
  };

  return {
    ...plans,
    mode,
    changeMode,
    resetPlanning: () => setBlankMode("normal"),
  };
}
