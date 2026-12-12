import { useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import type { QueuedSessionMessage } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import type { SessionView } from "@/features/session/state/session-store";
import { useTranslation } from "@/lib/i18n";

/** Displays the pending input above the editor with a cancel action for each message. */
export function ComposerQueuedMessages({
  queue,
  onDelete,
}: {
  readonly queue: Pick<SessionView, "steering" | "followUp"> | null;
  readonly onDelete: (messageId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const steering = queue?.steering ?? [];
  const followUp = queue?.followUp ?? [];
  const hasMessages = steering.length > 0 || followUp.length > 0;
  const deleteLabel = t("删除待发送消息");

  return (
    <>
      <span role="status" aria-atomic="true" className="sr-only">
        {hasMessages
          ? t("队列中有 {steering} 条引导消息和 {followUp} 条后续消息", {
              steering: steering.length,
              followUp: followUp.length,
            })
          : t("队列为空")}
      </span>
      {hasMessages ? (
        <div className="mb-2 rounded-xl border border-border/60 bg-muted/30">
          <p className="px-3 pt-1.5 text-xs font-medium text-muted-foreground">{t("待发送")}</p>
          <ul
            tabIndex={0}
            aria-label={t("待发送")}
            className="max-h-40 divide-y divide-border/40 overflow-y-auto overscroll-contain rounded-b-xl px-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
          >
            {steering.map((message) => (
              <QueuedMessageRow
                key={message.id}
                message={message}
                label={t("引导")}
                deleteLabel={deleteLabel}
                onDelete={onDelete}
              />
            ))}
            {followUp.map((message) => (
              <QueuedMessageRow
                key={message.id}
                message={message}
                label={t("后续")}
                deleteLabel={deleteLabel}
                onDelete={onDelete}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

function QueuedMessageRow({
  message,
  label,
  deleteLabel,
  onDelete,
}: {
  readonly message: QueuedSessionMessage;
  readonly label: string;
  readonly deleteLabel: string;
  readonly onDelete: (messageId: string) => Promise<void>;
}) {
  const [deleting, setDeleting] = useState(false);

  return (
    <li className="flex min-w-0 items-start gap-2 py-1.5 text-xs leading-6">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span
        data-locale-skip
        className="min-w-0 flex-1 wrap-anywhere whitespace-pre-wrap select-text"
      >
        {message.text}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0 text-muted-foreground hover:text-destructive"
        title={deleteLabel}
        aria-label={deleteLabel}
        disabled={deleting}
        onClick={async () => {
          setDeleting(true);
          try {
            await onDelete(message.id);
          } finally {
            setDeleting(false);
          }
        }}
      >
        {deleting ? <LoaderCircle className="animate-spin" /> : <X />}
      </Button>
    </li>
  );
}
