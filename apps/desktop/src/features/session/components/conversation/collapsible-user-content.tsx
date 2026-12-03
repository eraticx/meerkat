import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import { t, useLocaleStore } from "@/lib/i18n";

// leading-6 下约 20 行；内边距与切换按钮不计入正文预览高度。
const PREVIEW_HEIGHT_REM = 30;
const OVERFLOW_TOLERANCE_PX = 1;

/**
 * 保留完整用户内容，仅在允许折叠且实际超高时提供预览。
 * onToggle 在主动切换前报告容器与目标状态，onResize 在内容或容器布局变化后通知列表。
 * 纯图片可通过 collapsible 禁用折叠，观察器在卸载时清理。
 */
export function CollapsibleUserContent({
  children,
  collapsible,
  onToggle,
  onResize,
}: {
  readonly children: ReactNode;
  readonly collapsible: boolean;
  readonly onToggle?: (element: HTMLElement, expanded: boolean) => void;
  readonly onResize?: () => void;
}) {
  useLocaleStore((state) => state.locale);
  const contentId = useId();
  const container = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const containerElement = container.current;
    const contentElement = content.current;
    if (!containerElement || !contentElement) return;
    const measure = () => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      // 使用布局高度，避免消息入场的缩放动画影响超限判断。
      const exceedsPreview =
        collapsible &&
        contentElement.scrollHeight > PREVIEW_HEIGHT_REM * rem + OVERFLOW_TOLERANCE_PX;
      setOverflowing(exceedsPreview);
      if (!exceedsPreview) setExpanded(false);
    };
    measure();
    const observer = new ResizeObserver(() => {
      measure();
      onResize?.();
    });
    observer.observe(contentElement);
    observer.observe(containerElement);
    return () => observer.disconnect();
  }, [collapsible, onResize]);

  const clipped = collapsible && !expanded;
  return (
    <div ref={container} className="min-w-0 max-w-full">
      <div
        id={contentId}
        className={clipped ? "overflow-hidden" : undefined}
        style={clipped ? { maxHeight: `${PREVIEW_HEIGHT_REM}rem` } : undefined}
      >
        <div ref={content} className="flow-root" data-locale-skip>
          {children}
        </div>
      </div>
      {collapsible && overflowing ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => {
            if (container.current) onToggle?.(container.current, !expanded);
            setExpanded((current) => !current);
          }}
          className="mt-2 flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t(expanded ? "收起" : "展开全文")}
          {expanded ? (
            <ChevronUp className="size-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-3.5" aria-hidden="true" />
          )}
        </button>
      ) : null}
    </div>
  );
}
