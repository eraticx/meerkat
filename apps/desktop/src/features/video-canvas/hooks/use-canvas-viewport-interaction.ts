import { useEffect, useRef, useState, type RefObject } from "react";
import type { Node, ReactFlowInstance } from "@xyflow/react";

const SPACE_RESERVED_SELECTOR = [
  "input",
  "textarea",
  "select",
  "button",
  "a[href]",
  "summary",
  "video",
  "audio",
  "[contenteditable='true']",
  "[contenteditable='']",
  "[contenteditable='plaintext-only']",
  "[role='textbox']",
  "[role='searchbox']",
  "[role='combobox']",
  "[role='button']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='switch']",
  "[role='menuitem']",
  "[role='option']",
  "[role='tab']",
  "[role='slider']",
  ".nokey",
].join(", ");

const OPEN_OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]';
const ACTIVE_SELECTION_SELECTOR = ".react-flow__selection";
const IS_MAC_WEBKIT =
  typeof navigator !== "undefined" &&
  navigator.userAgent.includes("Macintosh") &&
  navigator.userAgent.includes("AppleWebKit") &&
  !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/i.test(navigator.userAgent);

function isSpaceReservedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(target.closest(SPACE_RESERVED_SELECTOR));
}

function hasVerticalScrollableAncestor(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  let current: Element | null = target;
  while (current) {
    if (current.scrollHeight > current.clientHeight + 1) {
      const overflowY = window.getComputedStyle(current).overflowY;
      if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
        return true;
      }
    }
    current = current.parentElement;
  }
  return false;
}

/**
 * 拦截空格抓手的 keydown。
 * macOS WebKit/WKWebView 在 keydown 被 preventDefault() 后会调用 NSCursor.setHiddenUntilMouseMoves(YES)，
 * 长按连发时会与拖拽鼠标移动交替显隐导致光标闪烁；在焦点链路无可滚动祖先且非保留控件时，
 * 仅阻止传播而不取消默认事件（Tauri WryWebViewParent 不会发出未处理按键提示音）。
 */
function consumeSpaceKeyDown(event: KeyboardEvent): void {
  const shouldPreventDefault =
    !IS_MAC_WEBKIT ||
    isSpaceReservedTarget(event.target) ||
    isSpaceReservedTarget(document.activeElement) ||
    hasVerticalScrollableAncestor(event.target) ||
    hasVerticalScrollableAncestor(document.activeElement);
  if (shouldPreventDefault) {
    event.preventDefault();
  }
  event.stopPropagation();
}

function hasOpenOverlay(): boolean {
  return Boolean(document.querySelector(OPEN_OVERLAY_SELECTOR));
}

function isSpaceKey(event: KeyboardEvent): boolean {
  return event.code === "Space" || event.key === " ";
}

/**
 * 管理画布视口的键盘交互：
 * - 按住空格进入临时抓手模式（隔离输入与交互控件焦点，窗口失焦、切页或右键时自动复位）；
 * - 支持 Ctrl / Cmd + + / - / 0 缩放画布或重置 100%，并阻止宿主窗口默认页面缩放。
 */
export function useCanvasViewportInteraction<FlowNode extends Node>({
  active,
  draggingNode,
  flowRef,
}: {
  /** 画布当前是否处于可见可交互标签页。 */
  readonly active: boolean;
  /** 是否有节点正在拖拽；节点拖拽期间不切入临时抓手。 */
  readonly draggingNode: boolean;
  /** React Flow 实例引用，用于执行缩放快捷键。 */
  readonly flowRef: RefObject<ReactFlowInstance<FlowNode> | null>;
}): { readonly spacePanning: boolean } {
  const [spacePanning, setSpacePanning] = useState(false);
  const spacePanningRef = useRef(false);
  const draggingNodeRef = useRef(draggingNode);

  useEffect(() => {
    draggingNodeRef.current = draggingNode;
  }, [draggingNode]);

  useEffect(() => {
    if (!active) return;

    const setSpaceState = (next: boolean) => {
      if (spacePanningRef.current === next) return;
      spacePanningRef.current = next;
      setSpacePanning(next);
    };
    const resetSpace = () => setSpaceState(false);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.key === "Process") return;

      // Ctrl / Cmd + (+ / - / 0) 缩放画布或重置 100%，避免触发 WebView 整体缩放。
      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        if (hasOpenOverlay()) return;
        const instance = flowRef.current;
        if (!instance) return;
        const isZoomIn =
          event.key === "+" ||
          event.key === "=" ||
          event.code === "Equal" ||
          event.code === "NumpadAdd";
        const isZoomOut =
          (!event.shiftKey && event.key === "-") ||
          (!event.shiftKey && event.code === "Minus") ||
          event.code === "NumpadSubtract";
        const isResetZoom =
          !event.shiftKey &&
          (event.key === "0" || event.code === "Digit0" || event.code === "Numpad0");

        if (isZoomIn) {
          event.preventDefault();
          void instance.zoomIn({ duration: 150 });
          return;
        }
        if (isZoomOut) {
          event.preventDefault();
          void instance.zoomOut({ duration: 150 });
          return;
        }
        if (isResetZoom) {
          event.preventDefault();
          void instance.zoomTo(1, { duration: 150 });
          return;
        }
        return;
      }

      if (!isSpaceKey(event) || event.altKey) return;

      if (spacePanningRef.current) {
        consumeSpaceKeyDown(event);
        return;
      }

      if (
        event.repeat ||
        event.shiftKey ||
        draggingNodeRef.current ||
        hasOpenOverlay() ||
        document.querySelector(ACTIVE_SELECTION_SELECTOR)
      ) {
        return;
      }
      if (isSpaceReservedTarget(event.target) || isSpaceReservedTarget(document.activeElement)) {
        return;
      }

      consumeSpaceKeyDown(event);
      setSpaceState(true);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (!isSpaceKey(event)) return;
      if (spacePanningRef.current) {
        event.preventDefault();
        event.stopPropagation();
      }
      setSpaceState(false);
    };

    const onVisibilityChange = () => {
      if (document.hidden) resetSpace();
    };

    // 捕获阶段优先拦截已聚焦节点上的空格，避免触发 React Flow 默认的节点激活/选择。
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", resetSpace);
    window.addEventListener("contextmenu", resetSpace);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", resetSpace);
      window.removeEventListener("contextmenu", resetSpace);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      spacePanningRef.current = false;
      setSpacePanning(false);
    };
  }, [active, flowRef]);

  return { spacePanning: active && spacePanning };
}
