import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

import { useMessageScroller } from "@/components/ui/message-scroller";
import { useEventCallback } from "@/hooks/use-event-callback";
import type { LoadHistoryOptions } from "./use-session-history";

const AUTO_LOAD_HISTORY_TOP_THRESHOLD = 128;

/**
 * 衔接对话列表的顶部翻页触发、首屏一次性补拉与阅读交互，具体前插保位统一由 Scroller 负责。
 */
export function useConversationScroll({
  viewport,
  ready,
  hasOlderHistory,
  isLoadingHistory,
  onLoadHistory,
}: {
  readonly viewport: RefObject<HTMLDivElement | null>;
  readonly ready: boolean;
  readonly hasOlderHistory: boolean;
  readonly isLoadingHistory: boolean;
  readonly onLoadHistory: (options?: LoadHistoryOptions) => Promise<boolean>;
}) {
  const { pauseForReading, restoreReadingPosition, scrollToMessage, scrollToEnd } =
    useMessageScroller();
  const loading = useRef(false);
  const checkedInitialOverflow = useRef(false);

  const loadHistory = useEventCallback(async (options?: LoadHistoryOptions) => {
    if (loading.current || isLoadingHistory || !hasOlderHistory) return false;
    loading.current = true;
    try {
      return await onLoadHistory(options);
    } finally {
      loading.current = false;
    }
  });

  // 首屏就绪且无正在进行的加载时仅检查一次：若首批历史折叠后仍占不满视口，自动补拉一批。
  // 不切 pauseForReading，保持贴底态，让补进的历史直接填满视口并维持自动跟随。
  useLayoutEffect(() => {
    const root = viewport.current;
    if (!ready || !root?.clientHeight || isLoadingHistory || checkedInitialOverflow.current) return;
    checkedInitialOverflow.current = true;
    if (hasOlderHistory && root.scrollHeight <= root.clientHeight) {
      void loadHistory();
    }
  }, [hasOlderHistory, isLoadingHistory, loadHistory, ready, viewport]);

  const loadHistoryNearTop = useEventCallback(() => {
    const root = viewport.current;
    if (!root || !hasOlderHistory || root.scrollTop > AUTO_LOAD_HISTORY_TOP_THRESHOLD) return;
    void loadHistory();
  });

  /** 收起视口上方的长消息时，保留该条消息的预览入口。 */
  const onUserMessageToggle = useCallback(
    (element: HTMLElement, expanded: boolean) => pauseForReading(element, !expanded),
    [pauseForReading],
  );

  const resumeLatest = useCallback(() => {
    scrollToEnd({ behavior: "smooth" });
  }, [scrollToEnd]);

  const jumpToMessage = useCallback(
    (id: string) => scrollToMessage(id, { align: "start", behavior: "smooth" }),
    [scrollToMessage],
  );

  return {
    loadHistory,
    loadHistoryNearTop,
    pauseForReading,
    resumeLatest,
    jumpToMessage,
    onUserMessageToggle,
    onUserMessageResize: restoreReadingPosition,
  };
}
