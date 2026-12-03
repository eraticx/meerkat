import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import {
  attachmentIdFromText,
  type Attachment,
  type PiSessionEntry,
  type QuotedUserMessage,
} from "@meerkat/protocol";

import { deletePendingAttachment } from "@/lib/api/attachments";
import { buildSessionBranch, type SessionView } from "@/features/session/state/session-store";

/** 待受理或发送失败的本地消息；冻结正文、引用和附件，供当前运行期间重新发送。 */
export interface PendingUserMessage {
  readonly id: string;
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly afterEntryId: string | null;
  readonly content: string;
  readonly quotedMessage?: QuotedUserMessage;
  readonly attachments: readonly Attachment[];
  readonly timestamp: number;
  readonly mode: "prompt" | "steer" | "follow-up";
  readonly status: "sending" | "accepted" | "failed";
  readonly acceptedEntryId: string | null;
  readonly error: string | null;
}

/** 创建与提交载荷一致的本地消息；唯一身份在失败和重发期间保持不变。 */
export function createPendingUserMessage(
  sessionId: string | null,
  projectId: string | null,
  afterEntryId: string | null,
  content: string,
  attachments: readonly Attachment[],
  mode: PendingUserMessage["mode"],
  quotedMessage?: QuotedUserMessage,
): PendingUserMessage {
  return {
    id: `pending-${crypto.randomUUID()}`,
    sessionId,
    projectId,
    afterEntryId,
    content,
    ...(quotedMessage ? { quotedMessage } : {}),
    attachments,
    timestamp: Date.now(),
    mode,
    status: "sending",
    acceptedEntryId: null,
    error: null,
  };
}

/** 按受理身份或锚点后的完整输入匹配原生记录，避免回执与事件乱序产生重复消息。 */
export function pendingUserMessageEntryId(
  message: PendingUserMessage,
  branch: readonly PiSessionEntry[],
): string | null {
  if (message.acceptedEntryId)
    return branch.find((entry) => entry.id === message.acceptedEntryId)?.id ?? null;
  const anchor = message.afterEntryId
    ? branch.findIndex((entry) => entry.id === message.afterEntryId)
    : -1;
  if (message.afterEntryId && anchor < 0) return null;
  for (const entry of branch.slice(anchor + 1)) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    const content = entry.message.content;
    const blocks =
      typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
    const text = blocks
      .flatMap((block) =>
        block.type === "text" && !attachmentIdFromText(block.text) ? [block.text] : [],
      )
      .join("");
    const attachmentIds = blocks.flatMap((block) => {
      const id = block.type === "text" ? attachmentIdFromText(block.text) : null;
      return id ? [id] : [];
    });
    if (
      text === message.content &&
      attachmentIds.length === message.attachments.length &&
      message.attachments.every((attachment, index) => attachment.id === attachmentIds[index])
    )
      return entry.id;
  }
  return null;
}

/**
 * 按会话保存本地发送记录；空白会话按项目归属，切换会话保留失败项。
 * @returns 当前输入所属的消息与同步更新操作；已受理消息在对应原生记录到达后释放。
 */
export function usePendingUserMessages(
  sessionId: string | null,
  projectId: string | null,
  views: Readonly<Record<string, SessionView>>,
) {
  const records = useRef(new Map<string, PendingUserMessage>());
  const [revision, render] = useReducer((value: number) => value + 1, 0);
  const belongsToCurrent = useCallback(
    (message: PendingUserMessage) =>
      message.sessionId === sessionId && (sessionId !== null || message.projectId === projectId),
    [sessionId, projectId],
  );
  const pendingUserMessages = useMemo(
    () => [...records.current.values()].filter(belongsToCurrent),
    [belongsToCurrent, revision],
  );

  const addPendingUserMessage = useCallback((message: PendingUserMessage) => {
    records.current.set(message.id, message);
    render();
  }, []);
  const updatePendingUserMessage = useCallback((id: string, patch: Partial<PendingUserMessage>) => {
    const message = records.current.get(id);
    if (!message) return;
    records.current.set(id, { ...message, ...patch });
    render();
  }, []);
  const removePendingUserMessage = useCallback((id: string) => {
    if (records.current.delete(id)) render();
  }, []);
  const getPendingUserMessage = (id: string) => {
    const message = records.current.get(id);
    return message && belongsToCurrent(message) ? message : null;
  };
  const hasPendingSubmission = () =>
    [...records.current.values()].some(
      (message) => belongsToCurrent(message) && message.status === "sending",
    );

  /** 新建会话时移交同一项目的本地消息，保留其他入口的失败记录。 */
  const movePendingMessagesToSession = (id: string) => {
    let changed = false;
    for (const [key, message] of records.current) {
      if (message.sessionId !== null || message.projectId !== projectId) continue;
      records.current.set(key, { ...message, sessionId: id });
      changed = true;
    }
    if (changed) render();
  };

  /** 删除会话时释放本地记录与尚未被后端归档的附件。 */
  const removeSessionPendingMessages = useCallback((id: string) => {
    const attachmentIds = new Set<string>();
    let changed = false;
    for (const [key, message] of records.current) {
      if (message.sessionId !== id) continue;
      records.current.delete(key);
      for (const attachment of message.attachments) attachmentIds.add(attachment.id);
      changed = true;
    }
    for (const attachmentId of attachmentIds)
      void deletePendingAttachment(attachmentId).catch(() => undefined);
    if (changed) render();
  }, []);

  useEffect(() => {
    let changed = false;
    for (const [id, message] of records.current) {
      const view = message.sessionId ? views[message.sessionId] : null;
      if (
        view &&
        pendingUserMessageEntryId(message, buildSessionBranch(view.entries, view.leafId))
      ) {
        records.current.delete(id);
        changed = true;
      }
    }
    if (changed) render();
  }, [views, revision]);

  return {
    pendingUserMessages,
    addPendingUserMessage,
    updatePendingUserMessage,
    removePendingUserMessage,
    getPendingUserMessage,
    hasPendingSubmission,
    movePendingMessagesToSession,
    removeSessionPendingMessages,
  };
}
