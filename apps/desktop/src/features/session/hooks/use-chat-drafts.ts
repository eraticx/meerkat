import { useCallback, useReducer, useRef, type SetStateAction } from "react";
import { MAX_SESSION_ATTACHMENTS, type Attachment } from "@meerkat/protocol";

import { deletePendingAttachment, uploadAttachment } from "@/lib/api/attachments";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

interface ChatDraft {
  key: string;
  text: string;
  attachments: Attachment[];
  isUploading: boolean;
  isSending: boolean;
}

/** 一次聊天提交的冻结内容；输入立即移交消息，finish 仅解除原草稿的发送锁。 */
export interface ChatDraftSubmission {
  readonly text: string;
  readonly attachments: readonly Attachment[];
  /** 结束受理等待；重复调用或草稿已删除时无操作，不修改用户后续输入。 */
  finish: () => void;
}

const EMPTY_ATTACHMENTS: Attachment[] = [];

function draftKey(sessionId: string | null, projectId: string | null): string {
  if (sessionId) return `session:${sessionId}`;
  return projectId ? `project:${projectId}` : "conversation:new";
}

function releaseAttachments(attachments: readonly Attachment[]): void {
  for (const attachment of attachments)
    void deletePendingAttachment(attachment.id).catch(() => undefined);
}

/**
 * 保存 App 本次运行期的聊天文字与图片；已有会话优先按会话归属，否则按项目或“对话”入口归属。
 * @param sessionId 当前真实会话，null 表示尚未首次发送。
 * @param projectId 空白输入所属项目，null 表示独立“对话”入口。
 * @param setError 仅向当前草稿报告上传错误，不把迟到错误展示到其他输入中。
 * @returns 归属绑定的输入、附件和提交操作；不持久化，也不管理图片模式参考图。
 */
export function useChatDrafts(
  sessionId: string | null,
  projectId: string | null,
  setError: (error: string | null) => void,
) {
  // 异步操作捕获记录身份；移交只改归属，删除后旧回执不能创建新记录。
  const records = useRef(new Map<string, ChatDraft>());
  const deletedKeys = useRef(new Set<string>());
  const [, render] = useReducer((revision: number) => revision + 1, 0);
  const key = draftKey(sessionId, projectId);
  const activeKey = useRef(key);
  activeKey.current = key;

  const publish = useCallback((record: ChatDraft) => {
    if (records.current.get(record.key) !== record) return;
    if (!record.text && !record.attachments.length && !record.isUploading && !record.isSending)
      records.current.delete(record.key);
    render();
  }, []);

  const getOrCreate = useCallback((scope: string): ChatDraft | null => {
    if (deletedKeys.current.has(scope)) return null;
    const existing = records.current.get(scope);
    if (existing) return existing;
    const record: ChatDraft = {
      key: scope,
      text: "",
      attachments: [],
      isUploading: false,
      isSending: false,
    };
    records.current.set(scope, record);
    return record;
  }, []);

  const setText = useCallback(
    (scope: string, update: SetStateAction<string>) => {
      const previous = records.current.get(scope)?.text ?? "";
      const text = typeof update === "function" ? update(previous) : update;
      if (text === previous) return;
      const record = getOrCreate(scope);
      if (!record) return;
      record.text = text;
      publish(record);
    },
    [getOrCreate, publish],
  );

  const setDraft = useCallback(
    (update: SetStateAction<string>) => setText(key, update),
    [key, setText],
  );
  /** 按事件所属会话写入，避免导航交界处的扩展输入或图片提交回执写入其他草稿。 */
  const setSessionDraft = useCallback(
    (id: string, text: string) => setText(draftKey(id, null), text),
    [setText],
  );

  /** 在选中新建会话之前移交同一记录；正在上传或等待受理的回执继续跟随该记录。 */
  const moveToSession = useCallback(
    (id: string) => {
      const record = records.current.get(key);
      if (!record) return;
      records.current.delete(key);
      record.key = draftKey(id, null);
      records.current.set(record.key, record);
      publish(record);
    },
    [key, publish],
  );

  /** 删除真实会话后释放其草稿；暂存删除接口不会删除其他会话或历史消息的文件。 */
  const removeSessionDraft = useCallback((id: string) => {
    const scope = draftKey(id, null);
    deletedKeys.current.add(scope);
    const record = records.current.get(scope);
    records.current.delete(scope);
    if (record) {
      releaseAttachments(record.attachments);
      render();
    }
  }, []);

  /** 冻结并立即清空当前输入；上传未完成或正在等待受理时返回 null，携带图片或带批注引用时允许空正文提交。 */
  const beginSubmission = useCallback(
    (options?: { readonly allowEmptyText?: boolean }): ChatDraftSubmission | null => {
      const existing = records.current.get(key);
      if (existing && (existing.isUploading || existing.isSending)) return null;
      const hasAttachments = (existing?.attachments.length ?? 0) > 0;
      if (!options?.allowEmptyText && !hasAttachments && !existing?.text.trim()) return null;
      const record = existing ?? getOrCreate(key);
      if (!record) return null;
      const text = record.text;
      const attachments = [...record.attachments];
      record.text = "";
      record.attachments = [];
      record.isSending = true;
      publish(record);
      let finished = false;
      return {
        text,
        attachments,
        finish: () => {
          if (finished) return;
          finished = true;
          if (records.current.get(record.key) !== record) return;
          record.isSending = false;
          publish(record);
        },
      };
    },
    [getOrCreate, key, publish],
  );

  /** 上传回写发起操作的草稿；部分失败仍保留成功项，删除后的成功上传只释放暂存文件。 */
  const addAttachments = useCallback(
    async (files: readonly File[]): Promise<void> => {
      if (!files.length) return;
      const record = getOrCreate(key);
      if (!record || record.isUploading) return;
      const capacity = MAX_SESSION_ATTACHMENTS - record.attachments.length;
      if (files.length > capacity)
        setError(`每条消息最多可上传 ${MAX_SESSION_ATTACHMENTS} 张图片。`);
      if (capacity <= 0) return;
      record.isUploading = true;
      publish(record);
      const results = await Promise.allSettled(files.slice(0, capacity).map(uploadAttachment));
      const uploaded = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      if (records.current.get(record.key) !== record) {
        releaseAttachments(uploaded);
        return;
      }
      const remaining = MAX_SESSION_ATTACHMENTS - record.attachments.length;
      record.attachments = [...record.attachments, ...uploaded.slice(0, remaining)];
      record.isUploading = false;
      publish(record);
      releaseAttachments(uploaded.slice(remaining));
      const failed = results.find((result) => result.status === "rejected");
      if (failed && activeKey.current === record.key)
        setError(chatWorkspaceErrorMessage(failed.reason));
    },
    [getOrCreate, key, publish, setError],
  );

  /** 主动移除当前草稿图片；受理期间保留附件，防止在后端归档前删除输入文件。 */
  const removeAttachment = useCallback(
    async (attachmentId: string): Promise<void> => {
      const record = records.current.get(key);
      if (!record || record.isSending || !record.attachments.some(({ id }) => id === attachmentId))
        return;
      record.attachments = record.attachments.filter(({ id }) => id !== attachmentId);
      publish(record);
      await deletePendingAttachment(attachmentId).catch(() => undefined);
    },
    [key, publish],
  );

  const current = records.current.get(key);
  return {
    draft: current?.text ?? "",
    attachments: current?.attachments ?? EMPTY_ATTACHMENTS,
    isUploadingAttachments: current?.isUploading ?? false,
    isSendingDraft: current?.isSending ?? false,
    setDraft,
    setSessionDraft,
    moveToSession,
    removeSessionDraft,
    beginSubmission,
    addAttachments,
    removeAttachment,
  };
}
