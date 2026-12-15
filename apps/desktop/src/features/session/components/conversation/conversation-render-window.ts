import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import type { ConversationRenderItem } from "./conversation-render-items";

const VIEWPORT_BUFFER_PX = 1200;
const UNMOUNT_DELAY_MS = 400;
const BUSY_RECHECK_DELAY_MS = 1000;
const ENSURE_HOLD_MS = 1500;
/** 首屏尾部默认保持挂载的最小历史条目数，保证打开会话定位尾部时零闪烁。 */
const INITIAL_TAIL_MOUNT_COUNT = 12;

/**
 * 为长对话列表维护视口挂载窗口：保留外层 Scroller 壳节点以兼容保位与跳转，
 * 仅对视口上下缓冲区之外的历史条目延迟卸载重型子树并缓存卸载前实测高度。
 */
export class ConversationRenderWindow {
  private readonly elements = new Map<string, HTMLElement>();
  private readonly intersectingIds = new Set<string>();
  private readonly mountedIds = new Set<string>();
  private readonly heights = new Map<string, number>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly unmountTimers = new Map<string, number>();
  private readonly ensuredTimers = new Map<string, number>();
  private pinnedIds: ReadonlySet<string> = new Set();
  private viewport: HTMLElement | null = null;
  private observer: IntersectionObserver | null = null;

  /** 绑定或切换滚动视口，并以当前视口作为 IntersectionObserver 根容器。 */
  public setViewport(viewport: HTMLElement | null): void {
    if (this.viewport === viewport) return;
    this.viewport = viewport;
    this.observer?.disconnect();
    this.observer = null;
    if (!viewport || typeof IntersectionObserver === "undefined") return;
    this.observer = new IntersectionObserver(this.handleEntries, {
      root: viewport,
      rootMargin: `${VIEWPORT_BUFFER_PX}px 0px ${VIEWPORT_BUFFER_PX}px 0px`,
      threshold: 0,
    });
    for (const element of this.elements.values()) {
      this.observer.observe(element);
    }
  }

  /**
   * 更新必须保持挂载的条目集合（如首屏尾部回合与正在编辑的消息）。
   * 新纳入的条目会立即挂载，移出且不在视口缓冲区内的条目会按防抖延迟卸载。
   */
  public setPinnedIds(next: ReadonlySet<string>): void {
    const previous = this.pinnedIds;
    this.pinnedIds = next;
    for (const id of next) {
      if (!previous.has(id)) {
        this.cancelUnmount(id);
        this.mount(id);
      }
    }
    for (const id of previous) {
      if (!next.has(id) && !this.intersectingIds.has(id) && !this.ensuredTimers.has(id)) {
        this.scheduleUnmount(id, UNMOUNT_DELAY_MS);
      }
    }
  }

  /** 注册或注销条目的外层 DOM 壳节点，用于可见性观测与卸载前高度测量。 */
  public register(id: string, element: HTMLElement | null): void {
    const previous = this.elements.get(id);
    if (previous === element) return;
    if (previous) {
      this.observer?.unobserve(previous);
      this.elements.delete(id);
      this.intersectingIds.delete(id);
    }
    if (element) {
      element.dataset["renderWindowId"] = id;
      this.elements.set(id, element);
      this.observer?.observe(element);
    } else {
      this.cancelUnmount(id);
      this.cancelEnsured(id);
    }
  }

  /** 在跳转指定消息前预挂载目标条目，并在短暂保留窗口后交还给视口观察器管理。 */
  public ensureMounted(id: string): void {
    this.cancelUnmount(id);
    this.cancelEnsured(id);
    this.mount(id);
    const timer = window.setTimeout(() => {
      this.ensuredTimers.delete(id);
      if (!this.intersectingIds.has(id) && !this.pinnedIds.has(id)) {
        this.scheduleUnmount(id, UNMOUNT_DELAY_MS);
      }
    }, ENSURE_HOLD_MS);
    this.ensuredTimers.set(id, timer);
  }

  /** 返回指定条目当前是否应挂载完整内容。 */
  public isMounted(id: string): boolean {
    if (typeof IntersectionObserver === "undefined") return true;
    return this.pinnedIds.has(id) || this.mountedIds.has(id);
  }

  /** 订阅单条目的挂载状态变更，避免滚动时触发整个列表重渲染。 */
  public subscribe(id: string, listener: () => void): () => void {
    let bucket = this.listeners.get(id);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(id, bucket);
    }
    bucket.add(listener);
    return () => {
      const current = this.listeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(id);
    };
  }

  /** 返回卸载占位高度：优先使用卸载前实测高度，从未挂载过时返回按条目类型估算的高度。 */
  public getPlaceholderHeight(item: ConversationRenderItem): number {
    return this.heights.get(item.id) ?? estimateConversationItemHeight(item);
  }

  /** 释放观察器、定时器与缓存的高度表。 */
  public dispose(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.viewport = null;
    for (const timer of this.unmountTimers.values()) window.clearTimeout(timer);
    for (const timer of this.ensuredTimers.values()) window.clearTimeout(timer);
    this.unmountTimers.clear();
    this.ensuredTimers.clear();
    this.elements.clear();
    this.intersectingIds.clear();
    this.mountedIds.clear();
    this.heights.clear();
    this.listeners.clear();
  }

  private readonly handleEntries: IntersectionObserverCallback = (entries) => {
    for (const entry of entries) {
      const id = (entry.target as HTMLElement).dataset["renderWindowId"];
      if (!id) continue;
      if (entry.isIntersecting) {
        this.intersectingIds.add(id);
        this.cancelUnmount(id);
        this.mount(id);
      } else {
        this.intersectingIds.delete(id);
        if (!this.pinnedIds.has(id) && !this.ensuredTimers.has(id)) {
          this.scheduleUnmount(id, UNMOUNT_DELAY_MS);
        }
      }
    }
  };

  private mount(id: string): void {
    if (this.mountedIds.has(id)) return;
    this.mountedIds.add(id);
    this.notify(id);
  }

  private scheduleUnmount(id: string, delayMs: number): void {
    if (!this.mountedIds.has(id) || this.unmountTimers.has(id)) return;
    const timer = window.setTimeout(() => {
      this.unmountTimers.delete(id);
      if (this.intersectingIds.has(id) || this.pinnedIds.has(id) || this.ensuredTimers.has(id))
        return;
      const element = this.elements.get(id);
      if (element && hasProtectedInteraction(element)) {
        this.scheduleUnmount(id, BUSY_RECHECK_DELAY_MS);
        return;
      }
      if (element?.isConnected) {
        const measured = element.getBoundingClientRect().height;
        if (measured > 0) this.heights.set(id, measured);
      }
      if (this.mountedIds.delete(id)) this.notify(id);
    }, delayMs);
    this.unmountTimers.set(id, timer);
  }

  private cancelUnmount(id: string): void {
    const timer = this.unmountTimers.get(id);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    this.unmountTimers.delete(id);
  }

  private cancelEnsured(id: string): void {
    const timer = this.ensuredTimers.get(id);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    this.ensuredTimers.delete(id);
  }

  private notify(id: string): void {
    const bucket = this.listeners.get(id);
    if (!bucket) return;
    for (const listener of bucket) listener();
  }
}

/** 存在活跃文本选区或内部元素正持有焦点时延后卸载，避免打断划词或交互。 */
function hasProtectedInteraction(element: HTMLElement): boolean {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body && element.contains(active)) {
    return true;
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  const anchor = selection.anchorNode;
  const focus = selection.focusNode;
  return Boolean((anchor && element.contains(anchor)) || (focus && element.contains(focus)));
}

/** 为从未挂载过的视口外历史条目估算占位高度，减少首次向上滚动时的高度修正幅度。 */
function estimateConversationItemHeight(item: ConversationRenderItem): number {
  if (item.kind === "anchor") return 0;
  if (item.kind === "footer") return 40;
  if (item.kind === "tools") return 44;
  if (item.kind === "plans") return 88 * Math.max(1, item.plans.length);
  if (item.kind === "image") return 320;
  if (item.message.role === "user") {
    const length =
      typeof item.message.content === "string"
        ? item.message.content.length
        : item.message.content.reduce(
            (sum, block) => sum + (block.type === "text" ? block.text.length : 120),
            0,
          );
    return Math.min(260, Math.max(68, 52 + Math.ceil(length / 45) * 24));
  }
  if (item.message.role === "assistant") {
    const length = item.message.content.reduce(
      (sum, block) =>
        sum + (block.type === "text" ? block.text.length : block.type === "thinking" ? 80 : 0),
      0,
    );
    return Math.min(480, Math.max(56, 40 + Math.ceil(length / 65) * 24));
  }
  return 64;
}

/**
 * 为单个会话视口管理 ConversationRenderWindow 的生命周期、尾部固定集合与视口绑定。
 * 随会话视口卸载自动清理观察器、定时器与测量高度缓存。
 */
export function useConversationRenderWindow(
  viewport: RefObject<HTMLDivElement | null>,
  historyItems: readonly ConversationRenderItem[],
  editingEntryId: string | null,
) {
  const [renderWindow] = useState(() => new ConversationRenderWindow());
  useEffect(() => {
    if (viewport.current) renderWindow.setViewport(viewport.current);
    return () => renderWindow.dispose();
  }, [renderWindow, viewport]);

  const attachViewport = useCallback(
    (node: HTMLDivElement | null) => {
      viewport.current = node;
      renderWindow.setViewport(node);
    },
    [renderWindow, viewport],
  );

  const pinnedHistoryIds = useMemo(() => {
    const pinned = new Set<string>();
    const lastUserIndex = historyItems.findLastIndex(
      (item) => item.kind === "message" && item.message.role === "user",
    );
    const tailStart = Math.max(
      0,
      Math.min(
        historyItems.length - INITIAL_TAIL_MOUNT_COUNT,
        lastUserIndex >= 0 ? Math.max(0, lastUserIndex - 2) : historyItems.length,
      ),
    );
    for (let index = tailStart; index < historyItems.length; index += 1) {
      const item = historyItems[index];
      if (item) pinned.add(item.id);
    }
    if (editingEntryId) {
      for (const item of historyItems) {
        if (item.kind === "message" && item.entryId === editingEntryId) pinned.add(item.id);
      }
    }
    return pinned;
  }, [historyItems, editingEntryId]);

  useLayoutEffect(() => {
    renderWindow.setPinnedIds(pinnedHistoryIds);
  }, [renderWindow, pinnedHistoryIds]);

  return { renderWindow, attachViewport, pinnedHistoryIds };
}
