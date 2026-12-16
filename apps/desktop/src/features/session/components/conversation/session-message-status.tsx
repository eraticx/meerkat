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

/** 已有连续历史时，后台同步最新回复与模型正在生成共用同一条回复加载动效。 */
export function SessionMessageStatus({
  syncingReply,
  showGenerating,
}: {
  readonly syncingReply: boolean;
  readonly showGenerating: boolean;
}) {
  if (!syncingReply && !showGenerating) return null;
  return (
    <MessageScrollerItem
      messageId={syncingReply ? "status:syncing" : "status:generating"}
      className="mx-auto mb-4 w-full max-w-3xl px-6"
    >
      <AssistantGeneratingDots />
    </MessageScrollerItem>
  );
}
