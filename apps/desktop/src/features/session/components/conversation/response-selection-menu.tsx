import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MessageSquarePlus, MessageSquareText } from "lucide-react";

import type { AddQuoteOptions } from "@/features/session/hooks/use-response-quotes";
import { t, useLocaleStore } from "@/lib/i18n";
import { isImeCompositionEvent } from "@/lib/keyboard";

interface SelectedResponseText {
  readonly text: string;
  readonly anchorX: number;
  readonly topY: number;
  readonly bottomY: number;
  readonly range: Range;
}

/** 用选择器限定同一容器内可引用的正文，可选排除思考摘要等非正文区域。 */
interface QuoteSelectionBoundary {
  readonly textSelector: string;
  readonly containerSelector: string;
  readonly excludedSelector?: string;
}

const markdownControlsSelector =
  '.katex-mathml, [data-streamdown="code-block-header"], [data-streamdown="code-block-actions"]';

const responseBoundary: QuoteSelectionBoundary = {
  textSelector: "[data-response-quote-text]",
  containerSelector: "[data-response-quote-message]",
  excludedSelector: "[data-response-quote-excluded]",
};

const QUOTE_ANCHOR_HIGHLIGHT = "meerkat-quote-anchor";
const QUOTE_ANCHOR_STYLE_ID = "meerkat-quote-anchor-style";
const COMMENT_CARD_WIDTH = 340;
const COMMENT_CARD_ESTIMATED_HEIGHT = 172;
const VIEWPORT_PADDING = 8;

/**
 * 为 viewport 内同一合法正文容器的非空选区显示两阶段引用入口：
 * 阶段 1 提供一键纯引用与展开内联批注；阶段 2 锁定选区并允许就地输入批注再加入当前会话草稿。
 * boundary 可指定计划预览的独立边界；resetKey 随预览正文变化时清理旧菜单。
 */
export function ResponseSelectionMenu({
  viewport,
  disabled,
  onAddQuote,
  boundary = responseBoundary,
  resetKey,
}: {
  readonly viewport: RefObject<HTMLDivElement | null>;
  readonly disabled: boolean;
  readonly onAddQuote: (text: string, options?: AddQuoteOptions) => void;
  readonly boundary?: QuoteSelectionBoundary;
  readonly resetKey?: string;
}) {
  useLocaleStore((state) => state.locale);
  const [selected, setSelected] = useState<SelectedResponseText | null>(null);
  const [commenting, setCommenting] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const menu = useRef<HTMLDivElement | null>(null);
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const commentingRef = useRef(false);
  commentingRef.current = commenting;
  const { textSelector, containerSelector, excludedSelector } = boundary;

  const dismiss = () => {
    setSelected(null);
    setCommenting(false);
    setCommentDraft("");
  };

  useEffect(() => {
    const element = viewport.current;
    setSelected(null);
    setCommenting(false);
    setCommentDraft("");
    if (!element || disabled) return;
    const omittedSelector = [excludedSelector, markdownControlsSelector].filter(Boolean).join(", ");

    const validSelection = (): SelectedResponseText | null => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
      const range = selection.getRangeAt(0);
      const start =
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement;
      const end =
        range.endContainer instanceof Element
          ? range.endContainer
          : range.endContainer.parentElement;
      const startText = start?.closest(textSelector);
      const endText = end?.closest(textSelector);
      const container = startText?.closest(containerSelector);
      if (
        !startText ||
        !endText ||
        !container ||
        !element.contains(container) ||
        endText.closest(containerSelector) !== container ||
        start?.closest(omittedSelector) ||
        end?.closest(omittedSelector)
      ) {
        return null;
      }
      const text = responseSelectionText(range, selection.toString(), omittedSelector).trim();
      if (!text) return null;
      const rectangles = range.getClientRects();
      const rect = rectangles.item(rectangles.length - 1) ?? range.getBoundingClientRect();
      return {
        text,
        anchorX: rect.left + rect.width / 2,
        topY: rect.top,
        bottomY: rect.bottom,
        range: range.cloneRange(),
      };
    };

    const close = () => {
      setSelected(null);
      setCommenting(false);
      setCommentDraft("");
    };
    const update = () => {
      if (commentingRef.current) return;
      setSelected(validSelection());
    };
    const onScroll = () => {
      if (!commentingRef.current) close();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const onSelectionChange = () => {
      if (!commentingRef.current && !validSelection()) close();
    };
    element.addEventListener("mouseup", update);
    element.addEventListener("keyup", update);
    element.addEventListener("scroll", onScroll, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      element.removeEventListener("mouseup", update);
      element.removeEventListener("keyup", update);
      element.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [disabled, viewport, textSelector, containerSelector, excludedSelector, resetKey]);

  // 进入内联批注后聚焦输入框，并尝试用 CSS Custom Highlight 保持原文视觉锚点。
  useEffect(() => {
    if (!commenting || !selected) return;
    textarea.current?.focus();
    const highlights = (
      CSS as typeof CSS & {
        highlights?: {
          set: (name: string, highlight: unknown) => void;
          delete: (name: string) => void;
        };
      }
    ).highlights;
    const HighlightCtor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown })
      .Highlight;
    if (!highlights || !HighlightCtor) return;
    if (!document.getElementById(QUOTE_ANCHOR_STYLE_ID)) {
      const style = document.createElement("style");
      style.id = QUOTE_ANCHOR_STYLE_ID;
      style.textContent = `::highlight(${QUOTE_ANCHOR_HIGHLIGHT}) { background-color: color-mix(in oklch, var(--brand) 22%, transparent); }`;
      document.head.appendChild(style);
    }
    try {
      highlights.set(QUOTE_ANCHOR_HIGHLIGHT, new HighlightCtor(selected.range));
    } catch {
      return;
    }
    return () => {
      highlights.delete(QUOTE_ANCHOR_HIGHLIGHT);
    };
  }, [commenting, selected]);

  if (disabled || !selected) return null;

  const submitComment = () => {
    const comment = commentDraft.trim();
    if (!comment) return;
    onAddQuote(selected.text, { comment, focusComposer: false });
    window.getSelection()?.removeAllRanges();
    dismiss();
  };

  if (commenting) {
    const cardWidth = Math.min(COMMENT_CARD_WIDTH, window.innerWidth - VIEWPORT_PADDING * 2);
    const left = Math.max(
      VIEWPORT_PADDING,
      Math.min(window.innerWidth - cardWidth - VIEWPORT_PADDING, selected.anchorX - cardWidth / 2),
    );
    const preferBelow =
      selected.bottomY + 8 + COMMENT_CARD_ESTIMATED_HEIGHT <= window.innerHeight - VIEWPORT_PADDING;
    const top = preferBelow
      ? Math.max(VIEWPORT_PADDING, selected.bottomY + 8)
      : Math.max(VIEWPORT_PADDING, selected.topY - COMMENT_CARD_ESTIMATED_HEIGHT - 8);
    const excerptPreview = selected.text.replace(/\s+/g, " ").slice(0, 96);

    return createPortal(
      <div
        ref={menu}
        role="dialog"
        aria-label={t("添加批注")}
        style={{ left, top, width: cardWidth }}
        className="fixed z-50 rounded-xl border border-border/80 bg-popover p-2.5 text-popover-foreground shadow-lg"
      >
        <p
          className="mb-2 truncate border-l-2 border-foreground/25 pl-2 text-xs text-muted-foreground"
          data-locale-skip
        >
          {excerptPreview}
        </p>
        <textarea
          ref={textarea}
          rows={2}
          value={commentDraft}
          placeholder={t("写下批注或回复...")}
          aria-label={t("写下批注或回复...")}
          onChange={(event) => setCommentDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              dismiss();
              return;
            }
            if (isImeCompositionEvent(event)) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submitComment();
            }
          }}
          className="max-h-36 min-h-14 w-full resize-none rounded-lg border border-border/70 bg-muted/40 px-2.5 py-2 text-sm leading-[normal] text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-ring/60 focus:ring-2 focus:ring-ring/15"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={dismiss}
            className="inline-flex h-7 items-center rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            disabled={!commentDraft.trim()}
            onClick={submitComment}
            className="inline-flex h-7 items-center rounded-full bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45"
          >
            {t("添加批注")}
          </button>
        </div>
      </div>,
      document.body,
    );
  }

  const barX = Math.max(116, Math.min(window.innerWidth - 116, selected.anchorX));
  const barY = Math.max(
    VIEWPORT_PADDING,
    Math.min(
      window.innerHeight - 44,
      selected.topY > 48 ? selected.topY - 40 : selected.bottomY + 8,
    ),
  );

  return createPortal(
    <div
      ref={menu}
      style={{ left: barX, top: barY }}
      className="fixed z-50 flex h-8 -translate-x-1/2 items-center overflow-hidden rounded-md border bg-popover text-xs font-medium text-popover-foreground shadow-md"
      onPointerDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className="flex h-full items-center gap-1.5 px-2.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          onAddQuote(selected.text);
          window.getSelection()?.removeAllRanges();
          dismiss();
        }}
      >
        <MessageSquarePlus className="size-3.5" aria-hidden="true" />
        {t("添加到对话")}
      </button>
      <span className="h-4 w-px bg-border/80" aria-hidden="true" />
      <button
        type="button"
        className="flex h-full items-center gap-1.5 px-2.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setCommenting(true)}
      >
        <MessageSquareText className="size-3.5" aria-hidden="true" />
        {t("添加批注")}
      </button>
    </div>,
    document.body,
  );
}

/** 清理选区内的控件和隐藏公式表示，保留代码行、表格列和段落边界。 */
function responseSelectionText(range: Range, fallback: string, omittedSelector: string): string {
  const fragment = range.cloneContents();
  const extra = fragment.querySelectorAll(omittedSelector);
  if (!extra.length) return fallback;
  extra.forEach((element) => element.remove());
  const text = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (node.nodeName === "BR") return "\n";
    const value = Array.from(node.childNodes, text).join("");
    // Streamdown 用 code 的直属 span 表示一行；纯 textContent 会丢掉高亮代码的换行。
    if (node.nodeName === "SPAN" && node.parentElement?.nodeName === "CODE")
      return value.endsWith("\n") ? value : `${value}\n`;
    if (/^(TD|TH)$/.test(node.nodeName)) return `${value}\t`;
    return /^(P|DIV|PRE|BLOCKQUOTE|LI|TR|H[1-6])$/.test(node.nodeName) ? `${value}\n` : value;
  };
  return text(fragment).replace(/\n{3,}/g, "\n\n");
}
