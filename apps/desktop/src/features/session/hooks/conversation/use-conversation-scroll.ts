import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";

import { useMessageScroller } from "@/components/ui/message-scroller";

interface ReadingAnchor {
  readonly element: HTMLElement;
  readonly id: string;
  readonly offset: number;
}

/**
 * 衔接选文、时间轴和用户消息折叠的阅读意图，所有位置调整均调用 Scroller 的公开 API。
 * 普通跟随、新回合锚定与历史前插由 Scroller 管理；仅主动阅读时补偿异步内容的尺寸变化。
 */
export function useConversationScroll({
  viewport,
  content,
  latestUserId,
  ready,
}: {
  readonly viewport: RefObject<HTMLDivElement | null>;
  readonly content: RefObject<HTMLDivElement | null>;
  readonly latestUserId: string | undefined;
  readonly ready: boolean;
}) {
  const { scrollToMessage, scrollToEnd } = useMessageScroller();
  const reading = useRef(false);
  const scrollIntent = useRef(false);
  const anchor = useRef<ReadingAnchor | null>(null);
  const frame = useRef<number | null>(null);

  const capture = useCallback(
    (preferred?: HTMLElement): ReadingAnchor | null => {
      const root = viewport.current;
      const list = content.current;
      if (!root || !list) return null;
      const bounds = root.getBoundingClientRect();
      const row =
        preferred?.closest<HTMLElement>("[data-message-id]") ??
        Array.from(list.children).find((element): element is HTMLElement => {
          if (!(element instanceof HTMLElement) || !element.dataset["messageId"]) return false;
          const rect = element.getBoundingClientRect();
          return rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom;
        });
      if (!row?.dataset["messageId"] || !list.contains(row)) return null;
      return {
        element: row,
        id: row.dataset["messageId"],
        offset: row.getBoundingClientRect().top - bounds.top,
      };
    },
    [viewport, content],
  );

  /** Scroller 的 start 对齐会扣除内容内边距，补偿该值后才能精确保留视口偏移。 */
  const scrollToAnchor = useCallback(
    (saved: ReadingAnchor) => {
      const list = content.current;
      const padding = list ? Number.parseFloat(getComputedStyle(list).paddingBlockStart) || 0 : 0;
      scrollToMessage(saved.id, { scrollMargin: saved.offset - padding, behavior: "auto" });
    },
    [content, scrollToMessage],
  );

  /** 在当前位置执行无位移的显式定位，解除流式跟随而保留读者当前看到的内容。 */
  const pauseForReading = useCallback(() => {
    reading.current = true;
    scrollIntent.current = false;
    const saved = capture();
    anchor.current = saved;
    if (saved) scrollToAnchor(saved);
  }, [capture, scrollToAnchor]);

  const restore = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      const saved = anchor.current;
      const root = viewport.current;
      if (!reading.current || !saved || !root) return;
      if (!root.contains(saved.element)) {
        anchor.current = capture();
        return;
      }
      const offset = saved.element.getBoundingClientRect().top - root.getBoundingClientRect().top;
      if (Math.abs(offset - saved.offset) > 0.5) {
        scrollToAnchor(saved);
      }
    });
  }, [capture, scrollToAnchor, viewport]);

  /** 主动折叠以该消息为锚点；收起视口上方的长消息时使其预览回到可见位置。 */
  const onUserMessageToggle = useCallback(
    (element: HTMLElement, expanded: boolean) => {
      pauseForReading();
      const saved = capture(element);
      if (saved)
        anchor.current = { ...saved, offset: expanded ? saved.offset : Math.max(0, saved.offset) };
      restore();
    },
    [capture, pauseForReading, restore],
  );

  /** 原生滚动已由 Scroller 接收；这里仅更新阅读快照，不写 scrollTop。 */
  const recordScroll = useCallback(() => {
    const root = viewport.current;
    if (
      scrollIntent.current &&
      root &&
      root.scrollHeight - root.clientHeight - root.scrollTop <= 32
    ) {
      reading.current = false;
      anchor.current = null;
    } else if (reading.current) anchor.current = capture();
  }, [capture, viewport]);

  const markScrollIntent = useCallback(() => {
    reading.current = true;
    scrollIntent.current = true;
    anchor.current = capture();
  }, [capture]);

  const resumeLatest = useCallback(() => {
    reading.current = false;
    scrollIntent.current = false;
    anchor.current = null;
    scrollToEnd({ behavior: "smooth" });
  }, [scrollToEnd]);

  const jumpToMessage = useCallback(
    (id: string) => {
      reading.current = true;
      scrollIntent.current = false;
      anchor.current = null;
      return scrollToMessage(id, { align: "start", behavior: "smooth" });
    },
    [scrollToMessage],
  );

  // 新的用户回合交由 Scroller 定位，旧阅读快照不得把它拉回上一轮。
  useLayoutEffect(() => {
    reading.current = false;
    scrollIntent.current = false;
    anchor.current = null;
  }, [latestUserId]);

  useEffect(() => {
    const list = content.current;
    if (!ready || !list) return;
    const observer = new ResizeObserver(restore);
    observer.observe(list);
    return () => {
      observer.disconnect();
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [content, restore, ready]);

  return {
    pauseForReading,
    markScrollIntent,
    recordScroll,
    resumeLatest,
    jumpToMessage,
    onUserMessageToggle,
    onUserMessageResize: restore,
  };
}
