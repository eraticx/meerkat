import { LoaderCircle } from "lucide-react";
import { MessageScrollerItem } from "@/components/ui/message-scroller";
import { useTranslation } from "@/lib/i18n";
import { AssistantGeneratingDots } from "./session-message-row";

/** 共用首屏加载提示；delayed 给能快速挂载的缓存列表留出时间，避免闪现。 */
export function SessionMessagesLoading({ delayed = false }: { readonly delayed?: boolean }) {
  const { t } = useTranslation();
  return (
    <div
      className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-muted-foreground${
        delayed
          ? " animate-in fade-in fill-mode-both delay-150 duration-100 motion-reduce:duration-0"
          : ""
      }`}
      role="status"
    >
      <LoaderCircle className="size-5 motion-safe:animate-spin" aria-hidden="true" />
      <span className="text-sm">{t("正在加载消息")}</span>
    </div>
  );
}

/** 已有连续历史时，后台完成后的同步与模型正在生成使用不同的尾部提示。 */
export function SessionMessageStatus({
  syncingReply,
  showGenerating,
}: {
  readonly syncingReply: boolean;
  readonly showGenerating: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {syncingReply ? (
        <MessageScrollerItem
          messageId="status:syncing"
          className="mx-auto mb-4 w-full max-w-3xl px-6 text-sm text-muted-foreground"
        >
          <span role="status">{t("正在同步最新回复")}</span>
        </MessageScrollerItem>
      ) : showGenerating ? (
        <MessageScrollerItem
          messageId="status:generating"
          className="mx-auto mb-4 w-full max-w-3xl px-6"
        >
          <AssistantGeneratingDots />
        </MessageScrollerItem>
      ) : null}
    </>
  );
}
