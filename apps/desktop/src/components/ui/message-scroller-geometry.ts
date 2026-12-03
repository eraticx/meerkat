import type * as React from "react";

export type MessageScrollerDefaultScrollPosition = "start" | "end" | "last-anchor";
export type MessageScrollerButtonDirection = "start" | "end";
export type MessageScrollerScrollAlign = "start" | "center" | "end" | "nearest";

export interface MessageScrollerScrollOptions {
  align?: MessageScrollerScrollAlign;
  behavior?: ScrollBehavior;
  scrollMargin?: number;
}

export interface MessageScrollerScrollable {
  start: boolean;
  end: boolean;
}

export interface MessageScrollerVisibilityState {
  currentAnchorId: string | null;
  visibleMessageIds: string[];
}

export interface ExternalStore<T> {
  getSnapshot: () => T;
  hasListeners: () => boolean;
  setSnapshot: (next: T) => void;
  subscribe: (
    listener: () => void,
    onActivate?: () => void,
    onDeactivate?: () => void,
  ) => () => void;
}

export interface PendingScrollRequest {
  messageId: string;
  options: MessageScrollerScrollOptions | undefined;
}

export interface PrependRestoreState {
  element: HTMLElement;
  viewportTop: number;
  index: number;
}

export interface ScrollerContextValue {
  handleContentChange: () => void;
  handleResize: () => void;
  observeVisibility: () => void;
  pendingDefaultScrollStore: ExternalStore<boolean>;
  preserveScrollOnPrependRef: React.RefObject<boolean>;
  scrollToEnd: (options?: MessageScrollerScrollOptions) => boolean;
  scrollToMessage: (messageId: string, options?: MessageScrollerScrollOptions) => boolean;
  scrollToStart: (options?: MessageScrollerScrollOptions) => boolean;
  setContentElement: (element: HTMLDivElement | null) => void;
  setRootElement: (element: HTMLDivElement | null) => void;
  setSpacerElement: (element: HTMLDivElement | null) => void;
  setViewportElement: (element: HTMLDivElement | null) => void;
  stateStore: ExternalStore<MessageScrollerScrollable>;
  syncAfterScroll: () => void;
  unobserveVisibility: () => void;
  userScrollIntent: () => void;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  visibilityStore: ExternalStore<MessageScrollerVisibilityState>;
}

export type RegisterMessage = (
  messageId: string,
  element: HTMLDivElement | null,
  previousElement: HTMLDivElement | null,
) => void;

export const DEFAULT_SCROLL_EDGE_THRESHOLD = 8;
export const DEFAULT_SCROLL_PREVIOUS_ITEM_PEEK = 64;
export const DEFAULT_SCROLL_MARGIN = 0;
export const SCROLL_EPSILON = 0.5;
export const AUTOSCROLLING_TIMEOUT_MS = 180;
export const INITIAL_SCROLLABLE: MessageScrollerScrollable = { start: false, end: false };
const EMPTY_IDS: string[] = [];
export const INITIAL_VISIBILITY: MessageScrollerVisibilityState = {
  currentAnchorId: null,
  visibleMessageIds: EMPTY_IDS,
};

/** 创建可供 useSyncExternalStore 订阅的轻量外部状态源。 */
export function createStore<T>(initial: T, equals: (a: T, b: T) => boolean): ExternalStore<T> {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    hasListeners: () => listeners.size > 0,
    setSnapshot: (next) => {
      if (equals(snapshot, next)) return;
      snapshot = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener, onActivate, onDeactivate) => {
      const wasEmpty = listeners.size === 0;
      listeners.add(listener);
      if (wasEmpty) onActivate?.();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) onDeactivate?.();
      };
    },
  };
}

export function scrollableEquals(
  a: MessageScrollerScrollable,
  b: MessageScrollerScrollable,
): boolean {
  return a.start === b.start && a.end === b.end;
}

export function visibilityEquals(
  a: MessageScrollerVisibilityState,
  b: MessageScrollerVisibilityState,
): boolean {
  return (
    a.currentAnchorId === b.currentAnchorId &&
    a.visibleMessageIds.length === b.visibleMessageIds.length &&
    a.visibleMessageIds.every((id, index) => id === b.visibleMessageIds[index])
  );
}

export function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else ref.current = value;
}

export function composeRefs<T>(...refs: Array<React.Ref<T> | undefined>): React.RefCallback<T> {
  return (value) => {
    for (const ref of refs) assignRef(ref, value);
  };
}

function parsePixels(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function getPadding(element: Element): { start: number; end: number } {
  const style = window.getComputedStyle(element);
  return {
    start: parsePixels(style.paddingBlockStart || style.paddingTop),
    end: parsePixels(style.paddingBlockEnd || style.paddingBottom),
  };
}

export function getRowGap(element: Element | null): number {
  if (!element) return 0;
  const style = window.getComputedStyle(element);
  return parsePixels(style.rowGap === "normal" ? style.gap : style.rowGap);
}

/** 返回内容容器内除底部 spacer 外的全部条目元素。 */
export function getContentItems(content: HTMLElement, spacer: HTMLElement | null): HTMLElement[] {
  return Array.from(content.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child !== spacer,
  );
}

export function getViewportTop(element: HTMLElement, viewport: HTMLElement): number {
  return element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
}

export function getElementOffsetTop(element: HTMLElement, viewport: HTMLElement): number {
  return getViewportTop(element, viewport) + viewport.scrollTop;
}

/** 计算不含底部 spacer 的实际内容总高度，用于边缘检测和 spacer 需求计算。 */
export function measureContentHeight({
  content,
  spacer,
  viewport,
}: {
  content: HTMLElement;
  spacer: HTMLElement | null;
  viewport: HTMLElement;
}): number {
  const items = getContentItems(content, spacer);
  const padding = getPadding(content);
  const viewportTop = viewport.getBoundingClientRect().top;
  const scrollTop = viewport.scrollTop;
  let height = padding.start + padding.end;
  for (const item of items) {
    const rect = item.getBoundingClientRect();
    height = Math.max(height, rect.bottom - viewportTop + scrollTop + padding.end);
  }
  return height;
}

export function getMaxScrollTop(viewport: HTMLElement): number {
  return Math.max(0, viewport.scrollHeight - viewport.clientHeight);
}

export function computeScrollable({
  content,
  scrollEdgeThreshold,
  spacer,
  viewport,
}: {
  content: HTMLElement | null;
  scrollEdgeThreshold: number;
  spacer: HTMLElement | null;
  viewport: HTMLElement | null;
}): MessageScrollerScrollable {
  if (!content || !viewport) return INITIAL_SCROLLABLE;
  const contentHeight = measureContentHeight({ content, spacer, viewport });
  return {
    start: viewport.scrollTop > scrollEdgeThreshold,
    end: contentHeight - viewport.scrollTop - viewport.clientHeight > scrollEdgeThreshold,
  };
}

export function computeVisibility({
  content,
  scrollMargin,
  scrollPreviousItemPeek,
  spacer,
  viewport,
  visibleMessageIds,
}: {
  content: HTMLElement | null;
  scrollMargin: number;
  scrollPreviousItemPeek: number;
  spacer: HTMLElement | null;
  viewport: HTMLElement | null;
  visibleMessageIds: ReadonlySet<string>;
}): MessageScrollerVisibilityState {
  if (!content || !viewport) return INITIAL_VISIBILITY;
  const viewportRect = viewport.getBoundingClientRect();
  const anchorLine = viewportRect.top + scrollMargin + scrollPreviousItemPeek;
  const fallbackMeasure = typeof IntersectionObserver === "undefined";
  const visible: string[] = [];
  let currentAnchorId: string | null = null;
  for (const item of getContentItems(content, spacer)) {
    const id = item.dataset["messageId"];
    if (!id) continue;
    const isAnchor = item.dataset["scrollAnchor"] === "true";
    const rect = isAnchor || fallbackMeasure ? item.getBoundingClientRect() : null;
    if (
      fallbackMeasure && rect
        ? rect.bottom > anchorLine && rect.top < viewportRect.bottom
        : visibleMessageIds.has(id)
    ) {
      visible.push(id);
    }
    if (isAnchor && rect && rect.top <= anchorLine + SCROLL_EPSILON) {
      currentAnchorId = id;
    }
  }
  return visible.length === 0 && currentAnchorId === null
    ? INITIAL_VISIBILITY
    : { currentAnchorId, visibleMessageIds: visible };
}

export function computeTargetScrollTop({
  align,
  element,
  scrollMargin,
  spacer,
  viewport,
}: {
  align: MessageScrollerScrollAlign;
  element: HTMLElement;
  scrollMargin: number;
  spacer: HTMLElement | null;
  viewport: HTMLElement;
}): number {
  const offsetTop = getElementOffsetTop(element, viewport);
  const height = element.getBoundingClientRect().height;
  const padding = spacer?.parentElement ? getPadding(spacer.parentElement) : { start: 0, end: 0 };
  if (align === "center") {
    const innerHeight = Math.max(0, viewport.clientHeight - padding.start - padding.end);
    return offsetTop - padding.start - (innerHeight - height) / 2 - scrollMargin;
  }
  if (align === "end") {
    return offsetTop - viewport.clientHeight + height + padding.end + scrollMargin;
  }
  if (align === "nearest") {
    const elementBottom = offsetTop + height;
    const visibleTop = viewport.scrollTop + padding.start;
    const visibleBottom = viewport.scrollTop + viewport.clientHeight - padding.end;
    if (offsetTop >= visibleTop && elementBottom <= visibleBottom) return viewport.scrollTop;
    if (offsetTop < visibleTop) return offsetTop - padding.start - scrollMargin;
    return elementBottom - viewport.clientHeight + padding.end + scrollMargin;
  }
  return offsetTop - padding.start - scrollMargin;
}

export function computeSpacerHeight({
  content,
  scrollTop,
  spacer,
  viewport,
}: {
  content: HTMLElement;
  scrollTop: number;
  spacer: HTMLElement | null;
  viewport: HTMLElement;
}): number {
  return scrollTop + viewport.clientHeight - measureContentHeight({ content, spacer, viewport });
}

export function findLastAnchor(items: readonly HTMLElement[]): HTMLElement | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item?.dataset["scrollAnchor"] === "true") return item;
  }
  return null;
}

export function findFirstVisibleItem(
  items: readonly HTMLElement[],
  viewport: HTMLElement,
): HTMLElement | null {
  const bounds = viewport.getBoundingClientRect();
  for (const item of items) {
    if (!item.dataset["messageId"]) continue;
    const rect = item.getBoundingClientRect();
    if (rect.bottom > bounds.top && rect.top < bounds.bottom) return item;
  }
  return null;
}

/** 为视口和根节点同步 data-scrollable / data-autoscrolling 状态属性。 */
export function applyScrollableAttributes(
  elements: readonly (HTMLElement | null)[],
  scrollable: MessageScrollerScrollable,
  autoscrolling: boolean,
): void {
  const label = [scrollable.start && "start", scrollable.end && "end"].filter(Boolean).join(" ");
  for (const element of elements) {
    if (!element) continue;
    if (label) element.setAttribute("data-scrollable", label);
    else element.removeAttribute("data-scrollable");
    element.toggleAttribute("data-autoscrolling", autoscrolling);
  }
}

/** 根据初始定位策略与当前内容高度，决定应直接落到底部/顶部还是锚定最后一条用户消息。 */
export function resolveDefaultScrollAction({
  position,
  content,
  spacer,
  viewport,
}: {
  position: MessageScrollerDefaultScrollPosition;
  content: HTMLElement | null;
  spacer: HTMLElement | null;
  viewport: HTMLElement | null;
}): { kind: "start" | "end" } | { kind: "anchor"; element: HTMLElement } {
  if (position === "start") return { kind: "start" };
  if (position === "end" || !content || !viewport) return { kind: "end" };
  const lastAnchor = findLastAnchor(getContentItems(content, spacer));
  if (!lastAnchor) return { kind: "end" };
  const anchorTop = getElementOffsetTop(lastAnchor, viewport);
  const contentHeight = measureContentHeight({ content, spacer, viewport });
  return contentHeight - anchorTop <= viewport.clientHeight
    ? { kind: "end" }
    : { kind: "anchor", element: lastAnchor };
}

/** 捕获当前首个可见条目的视口偏移与索引，供后续历史前插恢复阅读位置。 */
export function capturePrependRestoreState(
  content: HTMLElement | null,
  spacer: HTMLElement | null,
  viewport: HTMLElement | null,
): PrependRestoreState | null {
  if (!content || !viewport) return null;
  const items = getContentItems(content, spacer);
  const firstVisible = findFirstVisibleItem(items, viewport);
  return firstVisible
    ? {
        element: firstVisible,
        viewportTop: getViewportTop(firstVisible, viewport),
        index: items.indexOf(firstVisible),
      }
    : null;
}

/** 按前插前记录的锚点视口偏移补偿 scrollTop，返回是否发生有效回补。 */
export function applyPrependRestoreOffset(
  saved: PrependRestoreState | null,
  viewport: HTMLElement | null,
): boolean {
  if (!saved || !viewport || !saved.element.isConnected) return false;
  const delta = getViewportTop(saved.element, viewport) - saved.viewportTop;
  if (Math.abs(delta) <= SCROLL_EPSILON) return false;
  viewport.scrollTop += delta;
  saved.viewportTop = getViewportTop(saved.element, viewport);
  return true;
}

/** 判断内容变化是否属于顶部历史前插；即使原首条元素被合并替换，仍可借助保位锚点索引识别。 */
export function didPrependContent(
  items: readonly HTMLElement[],
  previousFirst: HTMLElement | null,
  prependRestore: PrependRestoreState | null,
): boolean {
  const previousFirstIndex = previousFirst ? items.indexOf(previousFirst) : -1;
  if (previousFirstIndex > 0) return true;
  if (previousFirstIndex !== -1 || !prependRestore || prependRestore.index < 0) return false;
  if (!prependRestore.element.isConnected) return false;
  return items.indexOf(prependRestore.element) > prependRestore.index;
}

/** 将当前全部锚点登记为已处理，避免历史条目在后续 DOM 替换时再次触发锚定跳转。 */
export function markAnchorsHandled(
  items: readonly HTMLElement[],
  handled: WeakSet<HTMLElement>,
): void {
  for (const item of items) {
    if (item.dataset["scrollAnchor"] === "true") {
      handled.add(item);
    }
  }
}

/**
 * 仅收集位于所有已知锚点之后的新增未处理锚点。
 * 历史加载、顶部分页前插或中间缺失正文补齐中的锚点位于已知锚点之前，不会误判为新发送消息。
 */
export function findTrailingUnhandledAnchors(
  items: readonly HTMLElement[],
  handled: WeakSet<HTMLElement>,
): HTMLElement[] {
  let lastHandledAnchorIndex = -1;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item && item.dataset["scrollAnchor"] === "true" && handled.has(item)) {
      lastHandledAnchorIndex = index;
      break;
    }
  }
  const anchors: HTMLElement[] = [];
  for (let index = lastHandledAnchorIndex + 1; index < items.length; index += 1) {
    const item = items[index];
    if (item && item.dataset["scrollAnchor"] === "true" && !handled.has(item)) {
      anchors.push(item);
    }
  }
  return anchors;
}
