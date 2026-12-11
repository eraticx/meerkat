import { Popover } from "@base-ui/react/popover";
import { ChevronUp } from "lucide-react";

import type { SessionView } from "@/features/session/state/session-store";
import { useTranslation } from "@/lib/i18n";

/**
 * 预览活跃会话的待发消息，展开后按各队列的顺序显示完整入队文本。
 * @param props 当前会话的运行状态和队列文本。运行结束或队列清空时卸载浮层。
 */
export function ComposerQueuedMessages({
  view,
}: {
  readonly view: Pick<SessionView, "isActive" | "steering" | "followUp"> | null;
}) {
  const { t } = useTranslation();
  const steering = view?.isActive ? view.steering : [];
  const followUp = view?.isActive ? view.followUp : [];
  const groups = [
    { id: "steering", label: t("引导"), messages: steering },
    { id: "follow-up", label: t("后续"), messages: followUp },
  ].filter(({ messages }) => messages.length > 0);
  const hasMessages = groups.length > 0;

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
        <Popover.Root>
          <Popover.Trigger
            type="button"
            title={t("查看排队消息")}
            className="group/queue mb-2 flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg bg-muted/40 px-2.5 py-1.5 text-left text-xs outline-none transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring/40 data-popup-open:bg-muted/70"
          >
            <span className="shrink-0 font-medium text-foreground">{t("队列")}</span>
            <span aria-hidden="true" className="min-w-0 flex-1 text-muted-foreground">
              {groups.map(({ id, messages }) => (
                <span key={id} className="block truncate" data-locale-skip>
                  {messages[0]}
                </span>
              ))}
            </span>
            <ChevronUp
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground group-data-popup-open/queue:rotate-180"
            />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner
              side="top"
              align="start"
              sideOffset={20}
              collisionPadding={8}
              collisionAvoidance={{ side: "none", align: "shift" }}
              className="z-50 outline-hidden"
            >
              <Popover.Popup className="flex max-h-[min(20rem,var(--available-height))] w-(--anchor-width) max-w-(--available-width) flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-md outline-hidden">
                <Popover.Title className="shrink-0 border-b border-border/50 px-3 py-2 text-sm font-medium">
                  {t("队列")}
                </Popover.Title>
                <div
                  tabIndex={0}
                  className="min-h-0 space-y-3 overflow-y-auto overscroll-contain rounded-b-xl px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
                >
                  {groups.map(({ id, label, messages }) => (
                    <div key={id}>
                      <h3 className="flex items-baseline gap-1.5 text-xs font-medium text-muted-foreground">
                        {label} <span className="tabular-nums">{messages.length}</span>
                      </h3>
                      <ol className="mt-1 list-decimal space-y-1.5 pl-5 text-sm leading-5 marker:text-muted-foreground">
                        {messages.map((message, index) => (
                          <li
                            key={index}
                            data-locale-skip
                            className="wrap-anywhere whitespace-pre-wrap select-text"
                          >
                            {message}
                          </li>
                        ))}
                      </ol>
                    </div>
                  ))}
                </div>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      ) : null}
    </>
  );
}
