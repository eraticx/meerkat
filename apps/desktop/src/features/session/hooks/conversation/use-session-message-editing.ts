import { useEffect, useState } from "react";

import { replaceSessionMessage, setSessionModel } from "@meerkat/local-client";
import {
  hasSessionInputContent,
  type LastUsedModel,
  type QuotedReferenceEntry,
  type Session,
} from "@meerkat/protocol";
import { useSessionStore } from "@/features/session/state/session-store";

import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { composeQuotedMessage, quotedPayload } from "@/features/session/hooks/use-response-quotes";

interface SessionMessageEditingOptions {
  readonly sessionId: string | null;
  readonly session: Session | null;
  readonly modelSelection: LastUsedModel | null;
  readonly isSessionActive: boolean;
  readonly isMutating: boolean;
  readonly setIsMutating: (value: boolean) => void;
  readonly setSessionActive: (sessionId: string, value: boolean) => void;
  readonly refreshSnapshot: (sessionId: string) => Promise<void>;
  readonly setError: (message: string | null) => void;
}

/**
 * Owns inline editing and branch replacement for the active Session's latest user message.
 *
 * @param options - Selected Session state and workspace mutation callbacks.
 * @returns Editing state plus start, cancel and replacement submission actions.
 */
export function useSessionMessageEditing(options: SessionMessageEditingOptions) {
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editQuotes, setEditQuotes] = useState<readonly QuotedReferenceEntry[]>([]);
  const [editHasImages, setEditHasImages] = useState(false);

  useEffect(() => {
    setEditingEntryId(null);
    setEditDraft("");
    setEditQuotes([]);
    setEditHasImages(false);
  }, [options.sessionId]);

  const startEditingMessage = (
    entryId: string,
    content: string,
    quotes: readonly QuotedReferenceEntry[] = [],
    hasImages = false,
  ): void => {
    if (options.isSessionActive || options.isMutating) return;
    setEditingEntryId(entryId);
    setEditDraft(content);
    setEditQuotes(quotes);
    setEditHasImages(hasImages);
  };

  const cancelEditingMessage = (): void => {
    setEditingEntryId(null);
    setEditDraft("");
    setEditQuotes([]);
    setEditHasImages(false);
  };

  const submitEditedMessage = async (): Promise<void> => {
    const body = editDraft.trim();
    const message = composeQuotedMessage(body, editQuotes);
    const quotedMessage = quotedPayload(body, editQuotes);
    const sessionId = options.sessionId;
    const entryId = editingEntryId;
    if (
      !sessionId ||
      !entryId ||
      !hasSessionInputContent({
        body,
        quotes: editQuotes,
        attachmentCount: editHasImages ? 1 : 0,
      }) ||
      options.isSessionActive ||
      options.isMutating
    ) {
      return;
    }

    options.setIsMutating(true);
    options.setError(null);
    options.setSessionActive(sessionId, true);
    try {
      // 如果当前选中的模型与会话模型不同，先更新会话模型
      if (
        options.modelSelection &&
        options.session &&
        (options.session.model?.provider !== options.modelSelection.providerId ||
          options.session.model?.modelId !== options.modelSelection.modelId)
      ) {
        await setSessionModel(sessionId, options.modelSelection);
        // 更新会话模型后立即刷新快照，确保 UI 显示最新的模型信息
        await options.refreshSnapshot(sessionId);
      }

      const acceptance = await replaceSessionMessage(sessionId, {
        entryId,
        message,
        ...(quotedMessage ? { quotedMessage } : {}),
      });
      useSessionStore.getState().rememberAcceptedRun(sessionId, acceptance.run);
      cancelEditingMessage();
      await options.refreshSnapshot(sessionId).catch((cause: unknown) => {
        options.setError(chatWorkspaceErrorMessage(cause));
      });
    } catch (cause) {
      options.setSessionActive(sessionId, false);
      // 接受前失败也可能已经提交新路径的设置，刷新后以服务端持久状态为准。
      await options.refreshSnapshot(sessionId).catch(() => undefined);
      options.setError(chatWorkspaceErrorMessage(cause));
    } finally {
      options.setIsMutating(false);
    }
  };

  return {
    editingEntryId,
    editDraft,
    editQuotes,
    setEditDraft,
    setEditQuotes,
    startEditingMessage,
    cancelEditingMessage,
    submitEditedMessage,
  };
}
