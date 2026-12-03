import { useRef, useState } from "react";
import type { Attachment } from "@meerkat/protocol";
import { deletePendingAttachment, uploadAttachment } from "@/lib/api/attachments";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

/** 管理上传草稿；epoch 变化时丢弃未完成上传，已接收来源的 Entry 所有权保护文件。 */
export function useComposerAttachments(setError: (error: string | null) => void, epoch = 0) {
  const currentEpoch = useRef(epoch);
  currentEpoch.current = epoch;
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const uploading = useRef(false);
  const addAttachments = async (files: readonly File[]): Promise<void> => {
    if (uploading.current) return;
    uploading.current = true;
    setIsUploading(true);
    const uploadEpoch = epoch;
    try {
      const uploaded = await Promise.all(files.map((file) => uploadAttachment(file)));
      if (currentEpoch.current !== uploadEpoch) {
        for (const attachment of uploaded)
          void deletePendingAttachment(attachment.id).catch(() => undefined);
        return;
      }
      setAttachments((current) => [...current, ...uploaded].slice(0, 10));
    } catch (cause) {
      if (currentEpoch.current === uploadEpoch) setError(chatWorkspaceErrorMessage(cause));
    } finally {
      uploading.current = false;
      setIsUploading(false);
    }
  };

  const removeAttachment = async (attachmentId: string): Promise<void> => {
    setAttachments((current) => current.filter(({ id }) => id !== attachmentId));
    await deletePendingAttachment(attachmentId).catch(() => undefined);
  };

  return { attachments, setAttachments, addAttachments, removeAttachment, isUploading };
}
