import {
  INITIAL_VISIBILITY,
  computeVisibility,
  createStore,
  visibilityEquals,
  type ExternalStore,
  type MessageScrollerVisibilityState,
} from "./message-scroller-geometry";

interface VisibilitySource {
  getContent: () => HTMLDivElement | null;
  getViewport: () => HTMLDivElement | null;
  getSpacer: () => HTMLDivElement | null;
  getScrollMargin: () => number;
  getScrollPreviousItemPeek: () => number;
  onMessageRegistered: (messageId: string) => void;
}

/**
 * 维护已挂载消息条目索引与 IntersectionObserver 可见性投影。
 * 仅在存在外部订阅方时启动观察器，避免无时间轴或无可见性消费者时产生额外观测开销。
 */
export class MessageVisibilityTracker {
  public readonly store: ExternalStore<MessageScrollerVisibilityState> = createStore(
    INITIAL_VISIBILITY,
    visibilityEquals,
  );

  private readonly elements = new Map<string, HTMLDivElement>();
  private readonly visibleIds = new Set<string>();
  private frame: number | null = null;
  private observer: IntersectionObserver | null = null;

  public constructor(private readonly source: VisibilitySource) {}

  /** 按 messageId 读取当前已挂载的条目 DOM 节点。 */
  public getElement(messageId: string): HTMLDivElement | undefined {
    return this.elements.get(messageId);
  }

  /** 注册或反注册条目节点，并同步可见性观察器。 */
  public register(
    messageId: string,
    element: HTMLDivElement | null,
    previousElement: HTMLDivElement | null,
  ): void {
    if (element) {
      this.elements.set(messageId, element);
      this.observer?.observe(element);
      this.scheduleSync();
      this.source.onMessageRegistered(messageId);
      return;
    }
    if (previousElement && this.elements.get(messageId) === previousElement) {
      this.elements.delete(messageId);
      this.visibleIds.delete(messageId);
      this.observer?.unobserve(previousElement);
      this.scheduleSync();
    }
  }

  /** 启动视口可见性观测并注册全部已知条目。 */
  public observe = (): void => {
    const viewport = this.source.getViewport();
    if (!viewport || !this.store.hasListeners()) return;
    if (typeof IntersectionObserver === "undefined") {
      this.scheduleSync();
      return;
    }
    this.observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset["messageId"];
          if (!id) continue;
          if (entry.isIntersecting) this.visibleIds.add(id);
          else this.visibleIds.delete(id);
        }
        this.scheduleSync();
      },
      {
        root: viewport,
        rootMargin: `${-(this.source.getScrollMargin() + this.source.getScrollPreviousItemPeek())}px 0px 0px 0px`,
        threshold: [0, 0.01, 0.5, 1],
      },
    );
    this.elements.forEach((element) => {
      this.observer?.observe(element);
    });
    this.scheduleSync();
  };

  /** 停止可见性观测并清空瞬时快照。 */
  public unobserve = (): void => {
    this.cancelFrame();
    this.observer?.disconnect();
    this.observer = null;
    this.visibleIds.clear();
    this.store.setSnapshot(INITIAL_VISIBILITY);
  };

  /** 在下一动画帧合并计算当前可见条目与锚点 ID。 */
  public scheduleSync(): void {
    if (!this.store.hasListeners() || this.frame !== null) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = null;
      if (!this.store.hasListeners()) return;
      this.store.setSnapshot(
        computeVisibility({
          content: this.source.getContent(),
          scrollMargin: this.source.getScrollMargin(),
          scrollPreviousItemPeek: this.source.getScrollPreviousItemPeek(),
          spacer: this.source.getSpacer(),
          viewport: this.source.getViewport(),
          visibleMessageIds: this.visibleIds,
        }),
      );
    });
  }

  /** 释放动画帧与观察器资源。 */
  public dispose(): void {
    this.cancelFrame();
    this.observer?.disconnect();
    this.observer = null;
  }

  private cancelFrame(): void {
    if (this.frame === null) return;
    window.cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}
