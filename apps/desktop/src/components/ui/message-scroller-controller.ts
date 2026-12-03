import * as React from "react";

import * as geom from "./message-scroller-geometry";
import type {
  ExternalStore,
  MessageScrollerDefaultScrollPosition,
  MessageScrollerScrollOptions,
  MessageScrollerScrollable,
  PendingScrollRequest,
  PrependRestoreState,
  RegisterMessage,
  ScrollerContextValue,
} from "./message-scroller-geometry";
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
class MessageScrollerController {
  public readonly viewportRef: React.RefObject<HTMLDivElement | null> = { current: null };
  public readonly preserveScrollOnPrependRef: React.RefObject<boolean> = { current: true };
  public readonly pendingDefaultScrollStore: ExternalStore<boolean>;
  public readonly stateStore: ExternalStore<MessageScrollerScrollable>;
  public readonly context: ScrollerContextValue;

  private readonly visibility: MessageVisibilityTracker;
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
  private prependRestore: PrependRestoreState | null = null;
  private root: HTMLDivElement | null = null;
  private spacer: HTMLDivElement | null = null;
  private spacerGap = 0;
  private spacerHeight = 0;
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
      getSpacer: () => this.spacer,
      getScrollMargin: () => this.options.scrollMargin,
      getScrollPreviousItemPeek: () => this.options.scrollPreviousItemPeek,
      onMessageRegistered: this.handleMessageRegistered,
    });
    this.context = {
      handleContentChange: this.handleContentChange,
      handleResize: this.handleResize,
      observeVisibility: this.visibility.observe,
      pendingDefaultScrollStore: this.pendingDefaultScrollStore,
      preserveScrollOnPrependRef: this.preserveScrollOnPrependRef,
      scrollToEnd: this.scrollToEnd,
      scrollToMessage: this.scrollToMessage,
      scrollToStart: this.scrollToStart,
      setContentElement: this.setContentElement,
      setRootElement: this.setRootElement,
      setSpacerElement: this.setSpacerElement,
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
      if (this.flushPendingScrollToMessage()) this.capturePrependRestore();
    });
  };

  private readonly setRootElement = (element: HTMLDivElement | null): void => {
    this.root = element;
    if (element) this.syncAttributes(this.stateStore.getSnapshot());
  };

  private readonly setViewportElement = (element: HTMLDivElement | null): void => {
    this.viewportRef.current = element;
    if (!element) return;
    this.syncAttributes(this.stateStore.getSnapshot());
    // 子内容的布局可能先于视口 ref 就绪，此时在视口挂载后补做初始定位。
    if (this.applyDefaultScrollPosition()) this.capturePrependRestore();
  };

  private readonly setContentElement = (element: HTMLDivElement | null): void => {
    this.content = element;
    if (!element) {
      this.itemCount = 0;
      this.firstItem = null;
      this.prependRestore = null;
    }
  };

  private readonly setSpacerElement = (element: HTMLDivElement | null): void => {
    this.spacer = element;
    this.spacerGap = geom.getRowGap(element?.parentElement ?? null);
    if (!element) this.spacerHeight = 0;
  };

  private readonly userScrollIntent = (): void => {
    if (this.mode !== "free-scrolling") {
      this.streamingTurn = null;
      this.mode = "free-scrolling";
    }
  };

  private readonly syncAfterScroll = (): void => {
    this.commitScrollState();
    this.visibility.scheduleSync();
    this.capturePrependRestore();
  };

  private readonly scrollToStart = ({
    behavior = "auto",
  }: MessageScrollerScrollOptions = {}): boolean => {
    if (!this.viewportRef.current) return false;
    this.setSpacerHeight(0);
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
    this.setSpacerHeight(0);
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

  private readonly handleContentChange = (): void => {
    if (!this.content) return;
    const items = geom.getContentItems(this.content, this.spacer);
    const previousCount = this.itemCount;
    const previousFirst = this.firstItem;
    this.itemCount = items.length;
    this.firstItem = items[0] ?? null;
    this.reconcileContentChange(items, previousCount, previousFirst);
    this.capturePrependRestore();
  };

  private reconcileContentChange(
    items: readonly HTMLElement[],
    previousCount: number,
    previousFirst: HTMLElement | null,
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
    if (
      this.preserveScrollOnPrependRef.current &&
      geom.didPrependContent(items, previousFirst, this.prependRestore)
    ) {
      geom.markAnchorsHandled(items, this.handledAnchors);
      this.restorePrependScroll();
      return;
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
      this.setSpacerHeight(0);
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
      this.commitScrollState();
      this.visibility.scheduleSync();
    }
  }

  private readonly handleResize = (): void => {
    if (this.mode === "following-bottom" && this.options.autoScroll) {
      this.scrollToEnd({ behavior: "auto" });
      return;
    }
    const previousSpacerHeight = this.spacerHeight;
    if (this.reanchorToAnchoredMessage()) {
      if (this.options.autoScroll && previousSpacerHeight > 0 && this.spacerHeight === 0) {
        this.scrollToEnd({ behavior: "auto" });
      }
      return;
    }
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

  private commitScrollState(): void {
    const raw = geom.computeScrollable({
      content: this.content,
      scrollEdgeThreshold: this.options.scrollEdgeThreshold,
      spacer: this.spacer,
      viewport: this.viewportRef.current,
    });
    const top = this.viewportRef.current?.scrollTop ?? 0;
    const movedUp = top < this.lastScrollTop - geom.SCROLL_EPSILON;
    this.lastScrollTop = top;
    if (
      this.options.autoScroll &&
      !raw.end &&
      this.mode !== "settling-jump" &&
      this.mode !== "anchored-to-message"
    ) {
      this.mode = "following-bottom";
    } else if (this.mode === "following-bottom" && raw.end && movedUp && !this.autoscrolling) {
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

  private setSpacerHeight(height: number): void {
    if (!this.spacer) return;
    const clamped = Math.max(0, Math.ceil(height));
    if (this.spacerHeight === clamped) return;
    this.spacerHeight = clamped;
    this.spacer.hidden = clamped === 0;
    this.spacer.style.height = `${clamped}px`;
    this.spacer.style.marginTop = clamped > 0 ? `${-this.spacerGap}px` : "";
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
      this.commitScrollState();
      return;
    }
    if (autoscrolling) this.setAutoscrolling(true);
    viewport.scrollTo({ top: clamped, behavior });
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
      spacer: this.spacer,
      viewport,
    });
    const spacerHeight = geom.computeSpacerHeight({
      content: this.content,
      scrollTop: targetTop,
      spacer: this.spacer,
      viewport,
    });
    this.setSpacerHeight(spacerHeight);
    this.mode = keepPreviousPeek ? "anchored-to-message" : "settling-jump";
    this.streamingTurn = keepPreviousPeek ? element : null;
    this.setScrollTop(targetTop, { behavior });
    this.prependRestore = {
      element,
      viewportTop: geom.getViewportTop(element, viewport),
      index: geom.getContentItems(this.content, this.spacer).indexOf(element),
    };
    this.visibility.scheduleSync();
    return true;
  }

  private reanchorToAnchoredMessage(): boolean {
    if (
      !this.streamingTurn ||
      !this.streamingTurn.isConnected ||
      this.mode !== "anchored-to-message"
    ) {
      return false;
    }
    return this.scrollToElement(this.streamingTurn, { align: "start" }, { keepPreviousPeek: true });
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

  private capturePrependRestore(): void {
    this.prependRestore = geom.capturePrependRestoreState(
      this.content,
      this.spacer,
      this.viewportRef.current,
    );
  }

  private restorePrependScroll(): boolean {
    if (!geom.applyPrependRestoreOffset(this.prependRestore, this.viewportRef.current))
      return false;
    this.scheduleStateCommit();
    this.visibility.scheduleSync();
    return true;
  }

  private applyDefaultScrollPosition(): boolean {
    const position = this.options.defaultScrollPosition;
    if (!position || this.defaultScrollPositionApplied || this.itemCount === 0) return false;
    const action = geom.resolveDefaultScrollAction({
      position,
      content: this.content,
      spacer: this.spacer,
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

/**
 * 为 `MessageScrollerProvider` 创建并同步单会话滚动控制器实例。
 *
 * @param options 自动跟随、初始滚动位置、边缘阈值与锚点留白配置。
 * @returns 稳定的上下文值及条目注册回调。
 */
export function useScrollerController({
  autoScroll = false,
  defaultScrollPosition = "end",
  scrollEdgeThreshold = geom.DEFAULT_SCROLL_EDGE_THRESHOLD,
  scrollPreviousItemPeek = geom.DEFAULT_SCROLL_PREVIOUS_ITEM_PEEK,
  scrollMargin = geom.DEFAULT_SCROLL_MARGIN,
}: Partial<ControllerOptions>): {
  context: ScrollerContextValue;
  registerMessage: RegisterMessage;
} {
  const options: ControllerOptions = {
    autoScroll,
    defaultScrollPosition,
    scrollEdgeThreshold,
    scrollPreviousItemPeek,
    scrollMargin,
  };
  const controllerRef = React.useRef<MessageScrollerController | null>(null);
  controllerRef.current ??= new MessageScrollerController(options);
  const controller = controllerRef.current;
  controller.updateOptions(options);

  React.useLayoutEffect(() => {
    controller.syncDefaultScrollPosition();
  }, [controller, defaultScrollPosition]);

  React.useLayoutEffect(() => {
    controller.syncAutoScroll();
  }, [autoScroll, controller]);

  React.useEffect(() => () => controller.dispose(), [controller]);

  return {
    context: controller.context,
    registerMessage: controller.registerMessage,
  };
}
