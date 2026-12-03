import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MessageSquarePlus } from "lucide-react";

import { t, useLocaleStore } from "@/lib/i18n";

interface SelectedResponseText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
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

/**
 * 为 viewport 内同一合法正文容器的非空选区显示引用入口，默认限制在一条已完成的模型回复。
 * boundary 可指定计划预览的独立边界；resetKey 随预览正文变化时清理旧菜单。
 * onAddQuote 接收去除首尾空白的纯文本快照，调用方负责加入当前会话的引用列表。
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
  readonly onAddQuote: (text: string) => void;
  readonly boundary?: QuoteSelectionBoundary;
  readonly resetKey?: string;
}) {
  useLocaleStore((state) => state.locale);
  const [selected, setSelected] = useState<SelectedResponseText | null>(null);
  const menu = useRef<HTMLButtonElement | null>(null);
  const { textSelector, containerSelector, excludedSelector } = boundary;

  useEffect(() => {
    const element = viewport.current;
    setSelected(null);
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
        x: Math.max(84, Math.min(window.innerWidth - 84, rect.left + rect.width / 2)),
        y: Math.max(
          8,
          Math.min(window.innerHeight - 44, rect.top > 48 ? rect.top - 40 : rect.bottom + 8),
        ),
      };
    };

    const update = () => setSelected(validSelection());
    const dismiss = () => setSelected(null);
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) dismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const onSelectionChange = () => {
      if (!validSelection()) dismiss();
    };
    element.addEventListener("mouseup", update);
    element.addEventListener("keyup", update);
    element.addEventListener("scroll", dismiss, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      element.removeEventListener("mouseup", update);
      element.removeEventListener("keyup", update);
      element.removeEventListener("scroll", dismiss, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [disabled, viewport, textSelector, containerSelector, excludedSelector, resetKey]);

  if (disabled || !selected) return null;
  return createPortal(
    <button
      ref={menu}
      type="button"
      style={{ left: selected.x, top: selected.y }}
      className="fixed z-50 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-md border bg-popover px-2.5 text-xs font-medium text-popover-foreground shadow-md hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => {
        onAddQuote(selected.text);
        window.getSelection()?.removeAllRanges();
        setSelected(null);
      }}
    >
      <MessageSquarePlus className="size-3.5" aria-hidden="true" />
      {t("添加到对话")}
    </button>,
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
