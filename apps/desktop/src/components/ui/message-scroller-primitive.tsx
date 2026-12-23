"use client";

import * as React from "react";

import { MessageScrollerController } from "./message-scroller-controller";
import {
  assignRef,
  composeRefs,
  DEFAULT_SCROLL_EDGE_THRESHOLD,
  DEFAULT_SCROLL_MARGIN,
  DEFAULT_SCROLL_PREVIOUS_ITEM_PEEK,
  type MessageScrollerButtonDirection,
  type MessageScrollerDefaultScrollPosition,
  type MessageScrollerScrollAlign,
  type MessageScrollerScrollOptions,
  type MessageScrollerScrollable,
  type MessageScrollerVisibilityState,
  type RegisterMessage,
  type ScrollerContextValue,
} from "./message-scroller-geometry";

export type {
  MessageScrollerButtonDirection,
  MessageScrollerDefaultScrollPosition,
  MessageScrollerScrollAlign,
  MessageScrollerScrollOptions,
  MessageScrollerScrollable,
  MessageScrollerVisibilityState,
};

export interface MessageScrollerProviderProps {
  children?: React.ReactNode;
  autoScroll?: boolean;
  defaultScrollPosition?: MessageScrollerDefaultScrollPosition;
  scrollEdgeThreshold?: number;
  scrollPreviousItemPeek?: number;
  scrollMargin?: number;
}

export type MessageScrollerProps = React.ComponentProps<"div">;

export type MessageScrollerViewportProps = React.ComponentProps<"div"> & {
  /** 报告滚动方向，含边缘的滚轮和按键输入，不含布局保位。 */
  onScrollDirection?: (direction: MessageScrollerButtonDirection) => void;
  preserveScrollOnPrepend?: boolean;
};

export type MessageScrollerContentProps = React.ComponentProps<"div"> & {
  /** 仅已提交的顶部前插递增该版本，以便在浏览器绘制前恢复位置。 */
  prependVersion?: number;
  spacerClassName?: string;
};

export type MessageScrollerItemProps = React.ComponentProps<"div"> & {
  messageId?: string;
  scrollAnchor?: boolean;
};

export interface MessageScrollerButtonRenderState {
  active: boolean;
  direction: MessageScrollerButtonDirection;
}

export type MessageScrollerButtonRender =
  | React.ReactElement<Record<string, unknown>>
  | ((
      props: React.ComponentPropsWithoutRef<"button"> & Record<string, unknown>,
      state: MessageScrollerButtonRenderState,
    ) => React.ReactElement | null);

export type MessageScrollerButtonProps = Omit<React.ComponentProps<"button">, "ref"> & {
  ref?: React.Ref<HTMLButtonElement>;
  behavior?: ScrollBehavior;
  direction?: MessageScrollerButtonDirection;
  render?: MessageScrollerButtonRender;
};

const SCROLL_INTENT_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
]);

const ScrollerContext = React.createContext<ScrollerContextValue | null>(null);
const RegisterMessageContext = React.createContext<RegisterMessage | null>(null);

function useScrollerContext(): ScrollerContextValue {
  const context = React.useContext(ScrollerContext);
  if (!context) {
    throw new Error("useMessageScroller must be used within a MessageScroller.");
  }
  return context;
}

function useRegisterMessage(): RegisterMessage {
  const register = React.useContext(RegisterMessageContext);
  if (!register) {
    throw new Error("MessageScrollerItem must be used within a MessageScroller.");
  }
  return register;
}

function usePendingDefaultScroll(): boolean {
  const { pendingDefaultScrollStore } = useScrollerContext();
  return React.useSyncExternalStore(
    pendingDefaultScrollStore.subscribe,
    pendingDefaultScrollStore.getSnapshot,
    pendingDefaultScrollStore.getSnapshot,
  );
}

/**
 * 读取对话滚动控制方法。阅读保位可指定条目内的元素，收起该条目时可要求其顶部留在视口内。
 *
 * @returns 跳转、暂停跟随及恢复阅读锚点的命令集合。
 * @throws 当在 `MessageScrollerProvider` 之外调用时抛出错误。
 */
export function useMessageScroller(): Pick<
  ScrollerContextValue,
  "pauseForReading" | "restoreReadingPosition" | "scrollToEnd" | "scrollToMessage" | "scrollToStart"
> {
  const { pauseForReading, restoreReadingPosition, scrollToEnd, scrollToMessage, scrollToStart } =
    useScrollerContext();
  return React.useMemo(
    () => ({
      pauseForReading,
      restoreReadingPosition,
      scrollToEnd,
      scrollToMessage,
      scrollToStart,
    }),
    [pauseForReading, restoreReadingPosition, scrollToEnd, scrollToMessage, scrollToStart],
  );
}

/**
 * 订阅视口两端是否仍可滚动，驱动回到底部等边缘入口。
 *
 * @returns `start` 与 `end` 两端的可滚动状态快照。
 */
export function useMessageScrollerScrollable(): MessageScrollerScrollable {
  const { stateStore } = useScrollerContext();
  return React.useSyncExternalStore(
    stateStore.subscribe,
    stateStore.getSnapshot,
    stateStore.getSnapshot,
  );
}

/**
 * 按需订阅可见消息 ID 与当前锚点；无订阅方时不创建 IntersectionObserver。
 *
 * @returns 当前视口内可见的条目 ID 列表及首个越过锚线的锚点 ID。
 */
export function useMessageScrollerVisibility(): MessageScrollerVisibilityState {
  const { observeVisibility, unobserveVisibility, visibilityStore } = useScrollerContext();
  const subscribe = React.useCallback(
    (listener: () => void) =>
      visibilityStore.subscribe(listener, observeVisibility, unobserveVisibility),
    [observeVisibility, unobserveVisibility, visibilityStore],
  );
  return React.useSyncExternalStore(
    subscribe,
    visibilityStore.getSnapshot,
    visibilityStore.getSnapshot,
  );
}

/** 为单会话视口提供滚动、锚定与可见性上下文。 */
function Provider({
  autoScroll = false,
  children,
  defaultScrollPosition = "end",
  scrollEdgeThreshold = DEFAULT_SCROLL_EDGE_THRESHOLD,
  scrollPreviousItemPeek = DEFAULT_SCROLL_PREVIOUS_ITEM_PEEK,
  scrollMargin = DEFAULT_SCROLL_MARGIN,
}: MessageScrollerProviderProps) {
  const options = {
    autoScroll,
    defaultScrollPosition,
    scrollEdgeThreshold,
    scrollPreviousItemPeek,
    scrollMargin,
  };
  const [controller] = React.useState(() => new MessageScrollerController(options));
  controller.updateOptions(options);
  React.useLayoutEffect(() => {
    controller.syncDefaultScrollPosition();
  }, [controller, defaultScrollPosition]);
  React.useLayoutEffect(() => {
    controller.syncAutoScroll();
  }, [autoScroll, controller]);
  React.useEffect(() => () => controller.dispose(), [controller]);

  return (
    <ScrollerContext.Provider value={controller.context}>
      <RegisterMessageContext.Provider value={controller.registerMessage}>
        {children}
      </RegisterMessageContext.Provider>
    </ScrollerContext.Provider>
  );
}

/** 承载对话滚动容器根节点与状态数据属性。 */
function Root({ children, ref, ...props }: MessageScrollerProps) {
  const { setRootElement } = useScrollerContext();
  const pendingScroll = usePendingDefaultScroll();
  const mergedRef = React.useMemo(() => composeRefs(setRootElement, ref), [setRootElement, ref]);
  return (
    <div ref={mergedRef} {...props} {...(pendingScroll ? { "data-pending-scroll": "" } : null)}>
      {children}
    </div>
  );
}

/** 承载实际滚动视口、用户输入意图监听与视口尺寸观察。 */
function Viewport({
  "aria-label": ariaLabel,
  children,
  onKeyDown,
  onScroll,
  onScrollDirection,
  onTouchMove,
  onWheel,
  preserveScrollOnPrepend = true,
  ref,
  role,
  tabIndex,
  ...props
}: MessageScrollerViewportProps) {
  const {
    handleResize,
    preserveScrollOnPrependRef,
    setViewportElement,
    syncAfterScroll,
    userScrollIntent,
    viewportRef,
  } = useScrollerContext();
  const pendingScroll = usePendingDefaultScroll();
  preserveScrollOnPrependRef.current = preserveScrollOnPrepend;
  const mergedRef = React.useMemo(
    () => composeRefs(setViewportElement, ref),
    [setViewportElement, ref],
  );

  React.useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(handleResize);
    });
    observer.observe(viewport);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [handleResize, viewportRef]);

  return (
    <div
      ref={mergedRef}
      role={role ?? "region"}
      aria-label={ariaLabel ?? "Messages"}
      tabIndex={tabIndex ?? 0}
      onScroll={(event) => {
        const direction = syncAfterScroll();
        if (direction) onScrollDirection?.(direction);
        onScroll?.(event);
      }}
      onWheel={(event) => {
        if (!event.ctrlKey && event.deltaY !== 0) {
          userScrollIntent(event.deltaY > 0);
          onScrollDirection?.(event.deltaY < 0 ? "start" : "end");
        }
        onWheel?.(event);
      }}
      onTouchMove={(event) => {
        userScrollIntent();
        onTouchMove?.(event);
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && SCROLL_INTENT_KEYS.has(event.key)) {
          const towardStart =
            event.key === "ArrowUp" ||
            event.key === "PageUp" ||
            event.key === "Home" ||
            (event.key === " " && event.shiftKey);
          userScrollIntent(!towardStart);
          onScrollDirection?.(towardStart ? "start" : "end");
        }
        onKeyDown?.(event);
      }}
      {...props}
      {...(pendingScroll ? { "data-pending-scroll": "" } : null)}
    >
      {children}
    </div>
  );
}

/** 监听子条目增删与尺寸变化，并维护底部占位 spacer 以支持新回合置顶留白。 */
function Content({
  "aria-relevant": ariaRelevant,
  children,
  prependVersion,
  ref,
  role,
  spacerClassName,
  ...props
}: MessageScrollerContentProps) {
  const {
    handleContentChange,
    handleResize,
    restoreReadingPosition,
    setContentElement,
    setSpacerElement,
  } = useScrollerContext();
  const localRef = React.useRef<HTMLDivElement | null>(null);
  const previousPrepend = React.useRef(prependVersion);
  const mergedRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      localRef.current = node;
      setContentElement(node);
      assignRef(ref, node);
    },
    [ref, setContentElement],
  );

  React.useLayoutEffect(() => {
    const content = localRef.current;
    if (!content) return;
    const prepended = (prependVersion ?? 0) > (previousPrepend.current ?? 0);
    previousPrepend.current = prependVersion;
    handleContentChange(prepended);
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => handleContentChange());
    observer.observe(content, { childList: true });
    return () => observer.disconnect();
  }, [handleContentChange, prependVersion]);

  React.useEffect(() => {
    const content = localRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      // 占位条目换成正文时在绘制前保位；流式跟随和边缘状态仍在下一帧合并处理。
      restoreReadingPosition();
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(handleResize);
    });
    observer.observe(content);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [handleResize, restoreReadingPosition]);

  return (
    <div
      ref={mergedRef}
      role={role ?? "log"}
      aria-relevant={ariaRelevant ?? "additions"}
      {...props}
    >
      {children}
      <div
        ref={setSpacerElement}
        aria-hidden="true"
        data-message-scroller-spacer=""
        hidden
        className={spacerClassName}
      />
    </div>
  );
}

/** 注册单个可测量消息条目；scrollAnchor 标记可被锚定的回合起点。 */
function Item({ messageId, ref, scrollAnchor = false, ...props }: MessageScrollerItemProps) {
  const registerMessage = useRegisterMessage();
  const previousRef = React.useRef<HTMLDivElement | null>(null);
  const mergedRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      const previous = previousRef.current;
      previousRef.current = node;
      if (messageId) registerMessage(messageId, node, previous);
      assignRef(ref, node);
    },
    [messageId, ref, registerMessage],
  );
  return (
    <div
      ref={mergedRef}
      data-message-id={messageId}
      data-scroll-anchor={scrollAnchor ? "true" : "false"}
      {...props}
    />
  );
}

function mergeElementProps(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const existing = merged[key];
    if (key === "className") {
      merged[key] = [existing, value].filter(Boolean).join(" ");
    } else if (
      key === "style" &&
      typeof existing === "object" &&
      existing !== null &&
      typeof value === "object" &&
      value !== null
    ) {
      merged[key] = { ...existing, ...value };
    } else if (
      /^on[A-Z]/.test(key) &&
      typeof existing === "function" &&
      typeof value === "function"
    ) {
      merged[key] = (event: { defaultPrevented?: boolean }) => {
        (value as (arg: unknown) => void)(event);
        if (!event?.defaultPrevented) (existing as (arg: unknown) => void)(event);
      };
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

/** 边缘滚动按钮原语；仅在对应边缘仍有未读内容时激活。 */
function Button({
  behavior = "smooth",
  children,
  direction = "end",
  onClick,
  ref,
  render,
  tabIndex,
  type = "button",
  ...props
}: MessageScrollerButtonProps) {
  const { scrollToEnd, scrollToStart, stateStore } = useScrollerContext();
  const onClickRef = React.useRef(onClick);
  onClickRef.current = onClick;
  const subscribe = React.useCallback(
    (listener: () => void) => stateStore.subscribe(listener),
    [stateStore],
  );
  const getActive = React.useCallback(() => {
    const snapshot = stateStore.getSnapshot();
    return direction === "start" ? snapshot.start : snapshot.end;
  }, [direction, stateStore]);
  const active = React.useSyncExternalStore(subscribe, getActive, getActive);

  const handleClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (!active) return;
      onClickRef.current?.(event);
      if (event.defaultPrevented) return;
      event.currentTarget.blur();
      if (direction === "start") scrollToStart({ behavior });
      else scrollToEnd({ behavior });
    },
    [active, behavior, direction, scrollToEnd, scrollToStart],
  );

  const state: MessageScrollerButtonRenderState = { active, direction };
  const buttonProps: React.ComponentPropsWithoutRef<"button"> & Record<string, unknown> = {
    type,
    inert: !active,
    ...(active ? (tabIndex !== undefined ? { tabIndex } : {}) : { tabIndex: -1 }),
    "data-active": active ? "true" : "false",
    "data-direction": direction,
    onClick: handleClick,
    children: children ?? <span>Scroll to {direction}</span>,
    ...props,
  };

  if (typeof render === "function") {
    return render(buttonProps, state);
  }
  if (React.isValidElement<Record<string, unknown>>(render)) {
    const existingRef = (render.props as { ref?: React.Ref<HTMLButtonElement> }).ref;
    const merged = mergeElementProps(buttonProps, render.props);
    return React.cloneElement(render, {
      ...merged,
      ref: composeRefs(existingRef, ref),
    });
  }
  return <button {...(ref !== undefined ? { ref } : {})} {...buttonProps} />;
}

export const MessageScroller = {
  Provider,
  Root,
  Viewport,
  Content,
  Item,
  Button,
};
