import type { Dispatch, SetStateAction } from "react";
import { followUpSession, promptSession, steerSession } from "@meerkat/local-client";
import { hasSessionInputContent } from "@meerkat/protocol";

import {
  buildSessionBranch,
  useSessionStore,
  type SessionView,
} from "@/features/session/state/session-store";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import type { ChatDraftSubmission } from "./use-chat-drafts";
import {
  createPendingUserMessage,
  pendingUserMessageEntryId,
  type PendingUserMessage,
  type usePendingUserMessages,
} from "./use-pending-user-message";
import { composeQuotedMessage, quotedPayload, type ResponseQuote } from "./use-response-quotes";

interface SessionSubmissionOptions {
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly view: SessionView | null;
  readonly canSubmit: boolean;
  readonly isMutating: boolean;
  readonly isSendingDraft: boolean;
  readonly beginSubmission: (options?: {
    readonly allowEmptyText?: boolean;
  }) => ChatDraftSubmission | null;
  readonly quotes: readonly ResponseQuote[];
  readonly clearQuotes: () => void;
  readonly pending: ReturnType<typeof usePendingUserMessages>;
  readonly ensureChatSession: () => Promise<string>;
  readonly refreshSnapshot: (sessionId: string) => Promise<void>;
  readonly getNavigationEpoch: () => number;
  readonly setIsMutating: Dispatch<SetStateAction<boolean>>;
  readonly setError: Dispatch<SetStateAction<string | null>>;
}

/**
 * 即时提交普通消息与队列输入，后台受理失败后保留冻结内容供用户重发。
 * @param options 当前会话、草稿移交与本地消息状态；异步回执按原消息身份更新。
 * @returns 发送、入队和重发操作；重发不读取或修改当前输入框内容。
 */
export function useSessionSubmission({
  sessionId,
  projectId,
  view,
  canSubmit,
  isMutating,
  isSendingDraft,
  beginSubmission,
  quotes,
  clearQuotes,
  pending,
  ensureChatSession,
  refreshSnapshot,
  getNavigationEpoch,
  setIsMutating,
  setError,
}: SessionSubmissionOptions) {
  const {
    addPendingUserMessage,
    updatePendingUserMessage,
    removePendingUserMessage,
    getPendingUserMessage,
    hasPendingSubmission,
  } = pending;

  /** 后台提交冻结消息；回执只处理原消息，新草稿始终保留。 */
  const sendPendingMessage = async (
    message: PendingUserMessage,
    finish?: () => void,
  ): Promise<void> => {
    const epoch = getNavigationEpoch();
    let targetSessionId = message.sessionId;
    setError(null);
    try {
      if (!targetSessionId) {
        setIsMutating(true);
        try {
          targetSessionId = await ensureChatSession();
        } finally {
          setIsMutating(false);
        }
      }
      updatePendingUserMessage(message.id, { sessionId: targetSessionId });
      const attachmentIds = message.attachments.map(({ id }) => id);
      const input = {
        message: message.content,
        ...(message.quotedMessage ? { quotedMessage: message.quotedMessage } : {}),
        ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      };
      const store = useSessionStore.getState();
      if (message.mode === "prompt") store.setActive(targetSessionId, true);
      const acceptance = await (message.mode === "prompt"
        ? promptSession(targetSessionId, input)
        : message.mode === "steer"
          ? steerSession(targetSessionId, input)
          : followUpSession(targetSessionId, input));
      if (acceptance.disposition === "accepted" && acceptance.run) {
        updatePendingUserMessage(message.id, {
          status: "accepted",
          acceptedEntryId: acceptance.run.id,
        });
      } else {
        removePendingUserMessage(message.id);
      }
      if (!useSessionStore.getState().sessions.some((item) => item.sessionId === targetSessionId))
        return;
      store.rememberAcceptedRun(targetSessionId, acceptance.run);
      // 已连接的活跃流会直接接收本次提交与回复事件；仅在未连接时补拉快照，避免中断流式输出。
      if (
        message.mode === "prompt" &&
        useSessionStore.getState().selectedSessionId === targetSessionId &&
        !useSessionStore.getState().views[targetSessionId]?.isConnected
      )
        void refreshSnapshot(targetSessionId).catch((cause: unknown) => {
          if (getNavigationEpoch() === epoch) setError(chatWorkspaceErrorMessage(cause));
        });
    } catch (cause) {
      const store = useSessionStore.getState();
      const currentView = targetSessionId ? store.views[targetSessionId] : null;
      if (
        currentView &&
        pendingUserMessageEntryId(
          message,
          buildSessionBranch(currentView.entries, currentView.leafId),
        )
      ) {
        removePendingUserMessage(message.id);
        return;
      }
      if (
        targetSessionId &&
        message.mode === "prompt" &&
        store.sessions.some((item) => item.sessionId === targetSessionId)
      )
        store.setActive(targetSessionId, false);
      updatePendingUserMessage(message.id, {
        status: "failed",
        error: chatWorkspaceErrorMessage(cause),
      });
    } finally {
      finish?.();
    }
  };

  /** 立即移交正文、引用和附件；同一会话等待回执时阻止重复提交。 */
  const submit = async (mode: PendingUserMessage["mode"] = "prompt"): Promise<void> => {
    if (isMutating || isSendingDraft || hasPendingSubmission() || !canSubmit) return;
    if (mode !== "prompt" && !sessionId) return;
    const allowEmptyText = hasSessionInputContent({ quotes });
    const submission = beginSubmission({ allowEmptyText });
    if (!submission) return;
    const body = submission.text.trim();
    if (!hasSessionInputContent({ body, quotes, attachmentCount: submission.attachments.length })) {
      submission.finish();
      return;
    }
    const message = createPendingUserMessage(
      sessionId,
      projectId,
      view?.leafId ?? null,
      composeQuotedMessage(body, quotes),
      submission.attachments,
      mode,
      quotedPayload(body, quotes),
    );
    addPendingUserMessage(message);
    clearQuotes();
    await sendPendingMessage(message, submission.finish);
  };

  /** 重发原消息；运行中沿用引导或后续队列，空闲时作为普通消息发送。 */
  const retryPendingMessage = async (id: string): Promise<void> => {
    const message = getPendingUserMessage(id);
    if (
      !message ||
      message.status !== "failed" ||
      isMutating ||
      isSendingDraft ||
      hasPendingSubmission()
    )
      return;
    const sending: PendingUserMessage = {
      ...message,
      afterEntryId: view?.leafId ?? null,
      mode: view?.isActive ? (message.mode === "steer" ? "steer" : "follow-up") : "prompt",
      status: "sending",
      error: null,
    };
    updatePendingUserMessage(id, sending);
    await sendPendingMessage(sending);
  };

  return {
    submit,
    queueMessage: (mode: "steer" | "follow-up") => submit(mode),
    retryPendingMessage,
  };
}
