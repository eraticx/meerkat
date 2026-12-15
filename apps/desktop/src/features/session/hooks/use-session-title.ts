import { useCallback } from "react";
import { clearSessionTitleError, setSessionName } from "@meerkat/local-client";
import { useSessionStore } from "@/features/session/state/session-store";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

/** 会话标题编辑和自动标题错误提示共用现有 API；失败不会改变聊天工作模式。 */
export function useSessionTitle(
  refreshSnapshot: (sessionId: string) => Promise<void>,
  setError: (error: string | null) => void,
) {
  const clearTitleGenerationError = useSessionStore((state) => state.clearTitleGenerationError);

  /** 通过 Pi 修改指定会话标题，成功后刷新当前详情，后台会话由概览同步，失败显示现有错误信息。 */
  const rename = async (sessionId: string, name: string): Promise<void> => {
    try {
      await setSessionName(sessionId, name);
      await refreshSnapshot(sessionId);
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    }
  };

  /** 乐观清除指定会话的标题错误提示；网络失败不阻断后续交互。 */
  const clearTitleError = useCallback(
    async (sessionId: string): Promise<void> => {
      clearTitleGenerationError(sessionId);
      try {
        await clearSessionTitleError(sessionId);
      } catch {
        // 与原有行为一致：下次权威快照会恢复尚未成功清除的提示。
      }
    },
    [clearTitleGenerationError],
  );
  return { rename, clearTitleError };
}
