import { useRef, useState } from "react";

import {
  MeerkatApiError,
  respondToSessionUi,
  decideSessionToolApproval,
} from "@meerkat/local-client";
import type { RespondSessionUiRequest } from "@meerkat/protocol";

import { useSessionStore } from "@/features/session/state/session-store";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

/**
 * 串行提交会话交互响应，并在请求失效时刷新权威状态。
 *
 * @param sessionId - 当前会话 ID；为空时不提交响应。
 * @param refreshSnapshot - 提交成功或请求失效后同步当前待确认请求；刷新前先清理已结束请求。
 * @param setError - 接收提交或刷新失败的提示；失效请求不作为操作错误。
 * @returns 提交状态和响应入口；重复点击被忽略，其他失败允许重试。
 */
export function useSessionUiResponse(
  sessionId: string | null,
  refreshSnapshot: (sessionId: string) => Promise<void>,
  setError: (error: string | null) => void,
) {
  const [isRespondingUi, setIsRespondingUi] = useState(false);
  const responding = useRef(false);

  const respondUi = async (requestId: string, value: RespondSessionUiRequest): Promise<void> => {
    if (!sessionId || responding.current) return;
    responding.current = true;
    setIsRespondingUi(true);
    setError(null);
    try {
      try {
        const pending = useSessionStore.getState().views[sessionId]?.pendingUiRequest;
        if (pending?.id === requestId && pending.type === "session_tool_approval_request") {
          await decideSessionToolApproval(sessionId, requestId, {
            decision: "confirmed" in value && value.confirmed ? "approve" : "reject",
          });
        } else {
          await respondToSessionUi(sessionId, requestId, value);
        }
      } catch (cause) {
        if (
          !(cause instanceof MeerkatApiError) ||
          !["SESSION_UI_REQUEST_EXPIRED", "TOOL_APPROVAL_CONFLICT"].includes(cause.code)
        ) {
          throw cause;
        }
      }
      useSessionStore.getState().completeUiRequest(sessionId, requestId);
      await refreshSnapshot(sessionId);
    } catch (cause) {
      if (useSessionStore.getState().selectedSessionId === sessionId)
        setError(chatWorkspaceErrorMessage(cause));
    } finally {
      responding.current = false;
      setIsRespondingUi(false);
    }
  };

  return { isRespondingUi, respondUi };
}
