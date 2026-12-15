import { useState } from "react";
import { X } from "lucide-react";

import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment";
import { ImagePreviewDialog } from "@/features/image-generation/components/image-preview-dialog";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { attachmentContentUrl } from "@/lib/api/attachments";
import { t } from "@/lib/i18n";

/** 用附件卡片展示已上传图片，预览状态局部持有，删除继续调用工作区原有动作。 */
export function ComposerAttachments({ workspace }: { readonly workspace: SessionWorkspace }) {
  const [previewedId, setPreviewedId] = useState<string | null>(null);
  const previewedAttachment = workspace.attachments.find(({ id }) => id === previewedId) ?? null;

  if (workspace.attachments.length === 0) return null;
  return (
    <>
      <div className="mb-2 flex gap-1 overflow-x-auto px-0.5 pt-0.5 pb-1">
        {workspace.attachments.map((attachment) => (
          <Attachment
            key={attachment.id}
            size="sm"
            className="relative aspect-4/3 w-36 min-w-0 overflow-visible border-0 bg-transparent has-data-[slot=attachment-content]:px-0 has-data-[slot=attachment-content]:py-0 has-data-[slot=attachment-media]:p-0"
          >
            <AttachmentMedia
              variant="image"
              className="size-full rounded-lg border bg-muted/30 p-0 group-data-[size=sm]/attachment:w-full"
            >
              <button
                type="button"
                title={t("预览图片")}
                aria-label={t("预览图片 {alt}", { alt: attachment.fileName })}
                onClick={() => setPreviewedId(attachment.id)}
                className="size-full cursor-zoom-in overflow-hidden rounded-lg outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <img
                  loading="lazy"
                  decoding="async"
                  src={attachmentContentUrl(attachment.id, workspace.selectedSessionId, 288)}
                  alt={attachment.fileName}
                  className="size-full object-cover"
                />
              </button>
            </AttachmentMedia>
            <AttachmentContent className="sr-only">
              <AttachmentTitle>{attachment.fileName}</AttachmentTitle>
            </AttachmentContent>
            <AttachmentActions className="absolute -top-1 -right-1">
              <AttachmentAction
                type="button"
                title={t("移除图片")}
                aria-label={`${t("移除图片")} ${attachment.fileName}`}
                disabled={workspace.isSendingDraft}
                onClick={() => {
                  if (previewedId === attachment.id) setPreviewedId(null);
                  void workspace.removeAttachment(attachment.id);
                }}
                className="size-6 rounded-full bg-foreground text-background shadow-sm ring-2 ring-card hover:bg-foreground/90"
              >
                <X className="size-3.5" />
              </AttachmentAction>
            </AttachmentActions>
          </Attachment>
        ))}
      </div>
      <ImagePreviewDialog
        image={
          previewedAttachment
            ? {
                src: attachmentContentUrl(previewedAttachment.id, workspace.selectedSessionId),
                alt: previewedAttachment.fileName,
              }
            : null
        }
        onClose={() => setPreviewedId(null)}
      />
    </>
  );
}
