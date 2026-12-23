import type { RefObject } from "react";

import * as geom from "./message-scroller-geometry";
import type {
  ExternalStore,
  MessageScrollerButtonDirection,
  MessageScrollerDefaultScrollPosition,
  MessageScrollerScrollOptions,
  MessageScrollerScrollable,
  PendingScrollRequest,
  RegisterMessage,
  ScrollerContextValue,
} from "./message-scroller-geometry";
import { MessageReadingPosition } from "./message-scroller-reading";
import { MessageVisibilityTracker } from "./message-scroller-visibility";

type ScrollMode = "following-bottom" | "free-scrolling" | "anchored-to-message" | "settling-jump";

interface ControllerOptions {
  autoScroll: boolean;
  defaultScrollPosition: MessageScrollerDefaultScrollPosition;
  scrollEdgeThreshold: number;
  scrollPreviousItemPeek: number;
  scrollMargin: number;
}

/**
 * 封装单会话消息视口的滚动状态机：负责初始定位、历史前插保位、尾部新回合锚定
 * 与流式自动跟随，并在整个 Provider 生命周期内提供稳定回调引用。
 */
export class MessageScrollerController {
  public readonly viewportRef: RefObject<HTMLDivElement | null> = { current: null };
  public readonly preserveScrollOnPrependRef: RefObject<boolean> = { current: true };
  public readonly pendingDefaultScrollStore: ExternalStore<boolean>;
  public readonly stateStore: ExternalStore<MessageScrollerScrollable>;
  public readonly context: ScrollerContextValue;

  private readonly visibility: MessageVisibilityTracker;
  private readonly reading: MessageReadingPosition;
  private readonly handledAnchors = new WeakSet<HTMLElement>();
  private options: ControllerOptions;
  private autoscrolling = false;
  private autoscrollingTimeout: number | null = null;
  private content: HTMLDivElement | null = null;
  private defaultScrollPositionApplied = false;
  private firstItem: HTMLElement | null = null;
  private itemCount = 0;
  private lastScrollTop = 0;
  private mode: ScrollMode;
  private pendingScrollFrame: number | null = null;
  private pendingScrollToMessage: PendingScrollRequest | null = null;
  private root: HTMLDivElement | null = null;
  private stateFrame: number | null = null;
  private streamingTurn: HTMLElement | null = null;

  public constructor(options: ControllerOptions) {
    this.options = options;
    this.mode = options.autoScroll ? "following-bottom" : "free-scrolling";
    this.pendingDefaultScrollStore = geom.createStore(
      options.defaultScrollPosition === "end" || options.defaultScrollPosition === "last-anchor",
      (a, b) => a === b,
    );
    this.stateStore = geom.createStore(geom.INITIAL_SCROLLABLE, geom.scrollableEquals);
    this.visibility = new MessageVisibilityTracker({
      getContent: () => this.content,
      getViewport: () => this.viewportRef.current,
      getSpacer: () => this.reading.spacerElement,
      getScrollMargin: () => this.options.scrollMargin,
      getScrollPreviousItemPeek: () => this.options.scrollPreviousItemPeek,
      onMessageRegistered: this.handleMessageRegistered,
    });
    this.reading = new MessageReadingPosition({
      getContent: () => this.content,
      getViewport: () => this.viewportRef.current,
      getMessage: (id) => this.visibility.getElement(id),
    });
    this.context = {
      handleContentChange: this.handleContentChange,
      handleResize: this.handleResize,
      observeVisibility: this.visibility.observe,
      pauseForReading: this.pauseForReading,
      pendingDefaultScrollStore: this.pendingDefaultScrollStore,
      preserveScrollOnPrependRef: this.preserveScrollOnPrependRef,
      restoreReadingPosition: this.restoreReadingPosition,
      scrollToEnd: this.scrollToEnd,
      scrollToMessage: this.scrollToMessage,
      scrollToStart: this.scrollToStart,
      setContentElement: this.setContentElement,
      setRootElement: this.setRootElement,
      setSpacerElement: this.reading.attachSpacer,
      setViewportElement: this.setViewportElement,
      stateStore: this.stateStore,
      syncAfterScroll: this.syncAfterScroll,
      unobserveVisibility: this.visibility.unobserve,
      userScrollIntent: this.userScrollIntent,
      viewportRef: this.viewportRef,
      visibilityStore: this.visibility.store,
    };
  }

  public updateOptions(next: ControllerOptions): void {
    const positionChanged = this.options.defaultScrollPosition !== next.defaultScrollPosition;
    this.options = next;
    if (positionChanged) this.defaultScrollPositionApplied = false;
  }

  public syncDefaultScrollPosition(): void {
    if (this.applyDefaultScrollPosition()) return;
    if (this.content !== null && this.itemCount === 0) {
      this.pendingDefaultScrollStore.setSnapshot(false);
    }
  }

  public syncAutoScroll(): void {
    if (this.options.autoScroll && this.mode === "following-bottom" && this.itemCount > 0) {
      this.scrollToEnd({ behavior: "auto" });
      return;
    }
    this.commitScrollState();
  }

  public dispose(): void {
    if (this.stateFrame !== null) window.cancelAnimationFrame(this.stateFrame);
    if (this.autoscrollingTimeout !== null) window.clearTimeout(this.autoscrollingTimeout);
    if (this.pendingScrollFrame !== null) window.cancelAnimationFrame(this.pendingScrollFrame);
    this.stateFrame = null;
    this.autoscrollingTimeout = null;
    this.pendingScrollFrame = null;
    this.visibility.dispose();
  }

  public readonly registerMessage: RegisterMessage = (messageId, element, previousElement) => {
    this.visibility.register(messageId, element, previousElement);
  };

  private readonly handleMessageRegistered = (messageId: string): void => {
    if (this.pendingScrollToMessage?.messageId !== messageId || this.pendingScrollFrame !== null) {
      return;
    }
    this.pendingScrollFrame = window.requestAnimationFrame(() => {
      this.pendingScrollFrame = null;
      this.flushPendingScrollToMessage();
    });
  };

  private readonly setRootElement = (element: HTMLDivElement | null): void => {
    this.root = element;
    if (element) this.syncAttributes(this.stateStore.getSnapshot());
  };

  private readonly setViewportElement = (element: HTMLDivElement | null): void => {
    this.viewportRef.current = element;
    if (!element) return;
    this.lastScrollTop = element.scrollTop;
    this.syncAttributes(this.stateStore.getSnapshot());
    // 子内容的布局可能先于视口 ref 就绪，此时在视口挂载后补做初始定位。
    if (this.applyDefaultScrollPosition()) this.reading.capture();
  };

  private readonly setContentElement = (element: HTMLDivElement | null): void => {
    this.content = element;
    if (!element) {
      this.itemCount = 0;
      this.firstItem = null;
      this.reading.clear();
    }
  };

  private readonly userScrollIntent = (towardEnd = false): void => {
    if (towardEnd && this.mode === "following-bottom") return;
    if (this.mode !== "free-scrolling") {
      this.streamingTurn = null;
      this.mode = "free-scrolling";
      this.reading.capture();
    }
    const viewport = this.viewportRef.current;
    // 已在底部时向下滚不产生 scroll 事件，但仍应恢复对新内容的跟随。
    if (
      towardEnd &&
      viewport &&
      viewport.scrollTop >= geom.getMaxScrollTop(viewport) - geom.SCROLL_EPSILON
    ) {
      this.commitScrollState("end");
    }
  };

  private readonly pauseForReading = (preferred?: HTMLElement, keepVisible?: boolean): void => {
    this.mode = "settling-jump";
    this.streamingTurn = null;
    this.reading.capture(preferred, keepVisible);
  };

  /** 同步原生滚动；布局补偿或尺寸收缩触发的回退不作为阅读方向。 */
  private readonly syncAfterScroll = (): MessageScrollerButtonDirection | null => {
    const viewport = this.viewportRef.current;
    if (!viewport) return null;
    const change = geom.detectScrollDirection(viewport, this.lastScrollTop);
    if (change === "clamped") this.restoreReadingPosition();
    const direction = change === "clamped" ? null : change;
    this.lastScrollTop = Math.max(0, viewport.scrollTop);
    if (this.mode !== "anchored-to-message") this.reading.trimSpacer();
    this.commitScrollState(direction);
    this.visibility.scheduleSync();
    if (direction) this.reading.capture();
    return direction;
  };

  private readonly scrollToStart = ({
    behavior = "auto",
  }: MessageScrollerScrollOptions = {}): boolean => {
    if (!this.viewportRef.current) return false;
    this.reading.resizeSpacer(0);
    this.streamingTurn = null;
    this.mode = "free-scrolling";
    this.setScrollTop(0, { behavior });
    this.visibility.scheduleSync();
    return true;
  };

  private readonly scrollToEnd = ({
    behavior = "auto",
  }: MessageScrollerScrollOptions = {}): boolean => {
    const viewport = this.viewportRef.current;
    if (!viewport) return false;
    this.reading.resizeSpacer(0);
    this.streamingTurn = null;
    this.mode = this.options.autoScroll ? "following-bottom" : "free-scrolling";
    this.setScrollTop(geom.getMaxScrollTop(viewport), { autoscrolling: true, behavior });
    this.visibility.scheduleSync();
    return true;
  };

  private readonly scrollToMessage = (
    messageId: string,
    options?: MessageScrollerScrollOptions,
  ): boolean => {
    const element = this.visibility.getElement(messageId);
    if (element) {
      this.markDefaultScrollApplied();
      this.pendingScrollToMessage = this.scrollToElement(element, options)
        ? null
        : { messageId, options };
      return true;
    }
    if (this.itemCount === 0) {
      this.pendingScrollToMessage = { messageId, options };
      this.markDefaultScrollApplied();
      return true;
    }
    return false;
  };

  private readonly handleContentChange = (prepended = false): void => {
    if (!this.content) return;
    const items = geom.getContentItems(this.content, this.reading.spacerElement);
    const previousCount = this.itemCount;
    const previousFirst = this.firstItem;
    this.itemCount = items.length;
    this.firstItem = items[0] ?? null;
    this.reconcileContentChange(items, previousCount, previousFirst, prepended);
    if (!this.reading.hasAnchors()) this.reading.capture();
  };

  private reconcileContentChange(
    items: readonly HTMLElement[],
    previousCount: number,
    previousFirst: HTMLElement | null,
    prepended: boolean,
  ): void {
    if (this.flushPendingScrollToMessage()) {
      geom.markAnchorsHandled(items, this.handledAnchors);
      return;
    }
    if (previousCount === 0) {
      geom.markAnchorsHandled(items, this.handledAnchors);
      if (items.length === 0) {
        this.pendingDefaultScrollStore.setSnapshot(false);
      } else if (
        this.applyDefaultScrollPosition() ||
        (this.options.autoScroll && this.scrollToEnd({ behavior: "auto" }))
      ) {
        return;
      }
      this.commitScrollState();
      this.visibility.scheduleSync();
      return;
    }
    const isPrepend = prepended || this.reading.didPrepend(items, previousFirst);
    if (isPrepend && this.preserveScrollOnPrependRef.current) {
      geom.markLeadingAnchorsHandled(items, this.handledAnchors);
      // 罕见同帧前插兼有尾部新发消息时，继续交由下方新锚点逻辑定位。
      if (geom.findTrailingUnhandledAnchors(items, this.handledAnchors).length === 0) {
        // 贴底态下（含首屏不足一屏自动补拉与续写补页）直接贴底，避免产生多余底部留白并维持自动跟随。
        if (this.mode === "following-bottom" && this.options.autoScroll) {
          this.scrollToEnd({ behavior: "auto" });
          return;
        }
        if (this.reanchorToAnchoredMessage()) return;
        this.restoreScrollAnchor(true);
        this.scheduleStateCommit();
        this.visibility.scheduleSync();
        return;
      }
    }

    const newAnchors = geom.findTrailingUnhandledAnchors(items, this.handledAnchors);
    geom.markAnchorsHandled(items, this.handledAnchors);
    if (newAnchors.length > 0) {
      if (this.options.autoScroll && this.mode === "following-bottom" && newAnchors.length > 1) {
        this.scrollToEnd({ behavior: "auto" });
        return;
      }
      const target = newAnchors[newAnchors.length - 1];
      if (target) {
        this.scrollToElement(target, { align: "start" }, { keepPreviousPeek: true });
        return;
      }
    }

    // 队列化或撤销的临时锚点被移除且无替代锚点时，及时释放陈旧 spacer 与锚定模式。
    if (
      this.mode === "anchored-to-message" &&
      this.streamingTurn &&
      !this.streamingTurn.isConnected
    ) {
      this.streamingTurn = null;
      this.reading.resizeSpacer(0);
      if (this.options.autoScroll) {
        this.scrollToEnd({ behavior: "auto" });
        return;
      }
      this.mode = "free-scrolling";
      this.commitScrollState();
      this.visibility.scheduleSync();
      return;
    }

    if (this.mode === "following-bottom" && this.options.autoScroll) {
      this.scrollToEnd({ behavior: "auto" });
    } else {
      if (!isPrepend) this.restoreReadingPosition();
      this.commitScrollState();
      this.visibility.scheduleSync();
    }
  }

  private readonly handleResize = (): void => {
    if (this.mode === "following-bottom" && this.options.autoScroll) {
      this.scrollToEnd({ behavior: "auto" });
      return;
    }
    if (this.reanchorToAnchoredMessage()) return;
    this.restoreReadingPosition();
    this.reading.trimSpacer();
    this.scheduleStateCommit();
    this.visibility.scheduleSync();
  };

  private syncAttributes(snapshot: MessageScrollerScrollable): void {
    geom.applyScrollableAttributes(
      [this.root, this.viewportRef.current],
      snapshot,
      this.autoscrolling,
    );
  }

  private commitScrollState(direction: MessageScrollerButtonDirection | null = null): void {
    const raw = geom.computeScrollable({
      content: this.content,
      scrollEdgeThreshold: this.options.scrollEdgeThreshold,
      spacer: this.reading.spacerElement,
      viewport: this.viewportRef.current,
    });
    // 短内容的顶部和底部可重叠；上翻与布局校正不能重新开启贴底跟随。
    if (
      this.options.autoScroll &&
      !raw.end &&
      this.mode === "free-scrolling" &&
      direction === "end"
    ) {
      this.mode = "following-bottom";
    } else if (
      this.mode === "following-bottom" &&
      raw.end &&
      direction === "start" &&
      !this.autoscrolling
    ) {
      this.mode = "free-scrolling";
    }
    const snapshot = this.mode === "following-bottom" ? { ...raw, end: false } : raw;
    this.syncAttributes(snapshot);
    this.stateStore.setSnapshot(snapshot);
  }

  private scheduleStateCommit(): void {
    if (this.stateFrame !== null) return;
    this.stateFrame = window.requestAnimationFrame(() => {
      this.stateFrame = null;
      this.commitScrollState();
    });
  }

  private setAutoscrolling(active: boolean): void {
    if (this.autoscrollingTimeout !== null) {
      window.clearTimeout(this.autoscrollingTimeout);
      this.autoscrollingTimeout = null;
    }
    if (this.autoscrolling !== active) {
      this.autoscrolling = active;
      this.commitScrollState();
    }
    if (active) {
      this.autoscrollingTimeout = window.setTimeout(() => {
        this.autoscrollingTimeout = null;
        this.autoscrolling = false;
        this.commitScrollState();
      }, geom.AUTOSCROLLING_TIMEOUT_MS);
    }
  }

  private setScrollTop(
    target: number,
    {
      behavior = "auto",
      autoscrolling = false,
    }: { behavior?: ScrollBehavior; autoscrolling?: boolean } = {},
  ): void {
    const viewport = this.viewportRef.current;
    if (!viewport) return;
    const clamped = Math.max(0, target);
    if (Math.abs(viewport.scrollTop - clamped) <= geom.SCROLL_EPSILON) {
      viewport.scrollTop = clamped;
      this.lastScrollTop = viewport.scrollTop;
      this.reading.capture();
      this.commitScrollState();
      return;
    }
    if (autoscrolling) this.setAutoscrolling(true);
    viewport.scrollTo({ top: clamped, behavior });
    if (behavior === "smooth") this.reading.clear();
    else {
      this.lastScrollTop = viewport.scrollTop;
      this.reading.capture();
    }
    this.scheduleStateCommit();
  }

  private markDefaultScrollApplied(): void {
    this.defaultScrollPositionApplied = true;
    this.pendingDefaultScrollStore.setSnapshot(false);
  }

  private scrollToElement(
    element: HTMLElement,
    {
      align = "start",
      behavior = "auto",
      scrollMargin: margin = this.options.scrollMargin,
    }: MessageScrollerScrollOptions = {},
    { keepPreviousPeek = false }: { keepPreviousPeek?: boolean } = {},
  ): boolean {
    const viewport = this.viewportRef.current;
    if (!this.content || !viewport || !this.content.contains(element)) return false;
    const targetTop = geom.computeTargetScrollTop({
      align,
      element,
      scrollMargin: keepPreviousPeek ? margin + this.options.scrollPreviousItemPeek : margin,
      spacer: this.reading.spacerElement,
      viewport,
    });
    const spacerHeight = geom.computeSpacerHeight({
      content: this.content,
      scrollTop: targetTop,
      spacer: this.reading.spacerElement,
      viewport,
    });
    this.reading.resizeSpacer(spacerHeight);
    this.mode = keepPreviousPeek ? "anchored-to-message" : "settling-jump";
    this.streamingTurn = keepPreviousPeek ? element : null;
    // 依赖尾部留白的定位必须同步完成，否则动画中间帧会把尚未用到的留白回收。
    this.setScrollTop(targetTop, { behavior: spacerHeight > 0 ? "auto" : behavior });
    this.visibility.scheduleSync();
    return true;
  }

  /** 留白用尽时恢复贴底跟随；绘制前保位和延迟尺寸处理共用这一状态切换。 */
  private reanchorToAnchoredMessage(): boolean {
    if (
      !this.streamingTurn ||
      !this.streamingTurn.isConnected ||
      this.mode !== "anchored-to-message"
    ) {
      return false;
    }
    const previousSpacerHeight = this.reading.spacerHeight;
    if (!this.scrollToElement(this.streamingTurn, { align: "start" }, { keepPreviousPeek: true })) {
      return false;
    }
    if (this.options.autoScroll && previousSpacerHeight > 0 && this.reading.spacerHeight === 0) {
      this.scrollToEnd({ behavior: "auto" });
    }
    return true;
  }

  private flushPendingScrollToMessage(): boolean {
    const pending = this.pendingScrollToMessage;
    if (!pending) return false;
    const element = this.visibility.getElement(pending.messageId);
    if (!element || !this.scrollToElement(element, pending.options)) return false;
    this.pendingScrollToMessage = null;
    this.markDefaultScrollApplied();
    return true;
  }

  private readonly restoreReadingPosition = (): void => {
    if (this.mode === "anchored-to-message") {
      this.reanchorToAnchoredMessage();
      return;
    }
    if (this.mode === "free-scrolling" || this.mode === "settling-jump") this.restoreScrollAnchor();
  };

  private restoreScrollAnchor(refresh = false): void {
    const viewport = this.viewportRef.current;
    if (!viewport || !this.reading.restore(refresh)) return;
    this.lastScrollTop = viewport.scrollTop;
    this.scheduleStateCommit();
    this.visibility.scheduleSync();
  }

  private applyDefaultScrollPosition(): boolean {
    const position = this.options.defaultScrollPosition;
    if (!position || this.defaultScrollPositionApplied || this.itemCount === 0) return false;
    const action = geom.resolveDefaultScrollAction({
      position,
      content: this.content,
      spacer: this.reading.spacerElement,
      viewport: this.viewportRef.current,
    });
    const applied =
      action.kind === "anchor"
        ? this.scrollToElement(action.element, { align: "start" }, { keepPreviousPeek: true })
        : action.kind === "end"
          ? this.scrollToEnd({ behavior: "auto" })
          : this.scrollToStart({ behavior: "auto" });
    if (!applied) return false;
    this.markDefaultScrollApplied();
    return true;
  }
}
