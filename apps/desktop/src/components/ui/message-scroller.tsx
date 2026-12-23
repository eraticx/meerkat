"use client";

import * as React from "react";
import {
  MessageScroller as MessageScrollerPrimitive,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "./message-scroller-primitive";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n";
import { ScrollAreaPrimitive, ScrollBar } from "@/components/ui/scroll-area";

import { Button } from "@/components/ui/button";
import { ArrowDownIcon } from "lucide-react";

/** 为单个对话视口管理滚动与条目状态；切换会话时由调用方重建。 */
function MessageScrollerProvider(
  props: React.ComponentProps<typeof MessageScrollerPrimitive.Provider>,
) {
  return <MessageScrollerPrimitive.Provider {...props} />;
}

/** 提供受高度约束的对话框架，滚动行为由 Provider 管理。 */
function MessageScroller({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Root>) {
  return (
    <MessageScrollerPrimitive.Root
      data-slot="message-scroller"
      className={cn(
        "group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden",
        className,
      )}
      {...props}
    />
  );
}

/**
 * 承载滚动视口与原生事件，允许透传 ref 给分页与选文功能。
 *
 * 视口由 Base UI ScrollArea 接管：原生滚动条被隐藏并替换为悬浮轨道，
 * 真实滚动节点仍然只有一个，控制器与外部 ref 共用同一元素，滚动保位只由控制器负责。
 */
function MessageScrollerViewport({
  className,
  children,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Viewport>) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="message-scroller-scroll-area"
      className="relative flex size-full min-h-0 min-w-0 flex-col"
    >
      <ScrollAreaPrimitive.Viewport
        render={<MessageScrollerPrimitive.Viewport />}
        data-slot="message-scroller-viewport"
        role="region"
        style={{ overflowAnchor: "none", overflowX: "hidden" }}
        className={cn(
          "size-full min-h-0 min-w-0 scroll-fade-b overscroll-contain contain-content data-pending-scroll:invisible",
          className,
        )}
        {...props}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
    </ScrollAreaPrimitive.Root>
  );
}

/**
 * 排列可测量条目并提供消息区域的无障碍语义。
 *
 * 内容节点同时作为 ScrollArea 的测量目标，流式输出与历史前插引起的尺寸变化
 * 会驱动悬浮滚动条同步更新。
 */
function MessageScrollerContent({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Content>) {
  return (
    <ScrollAreaPrimitive.Content
      render={<MessageScrollerPrimitive.Content />}
      data-slot="message-scroller-content"
      role="log"
      style={{ minWidth: 0 }}
      className={cn("flex h-max min-h-full flex-col gap-6", className)}
      {...props}
    />
  );
}

/** 用稳定 messageId 注册条目；scrollAnchor 标记有尺寸的回合起点。 */
function MessageScrollerItem({
  className,
  scrollAnchor = false,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Item>) {
  return (
    <MessageScrollerPrimitive.Item
      data-slot="message-scroller-item"
      scrollAnchor={scrollAnchor}
      className={cn("min-w-0 shrink-0", className)}
      {...props}
    />
  );
}

/** 滚向指定边缘并恢复相应跟随行为，按钮外观可覆盖。 */
function MessageScrollerButton({
  direction = "end",
  className,
  children,
  render,
  variant = "secondary",
  size = "icon-sm",
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Button> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  const { t } = useTranslation();
  return (
    <MessageScrollerPrimitive.Button
      data-slot="message-scroller-button"
      data-direction={direction}
      data-variant={variant}
      data-size={size}
      direction={direction}
      className={cn(
        "absolute inset-s-1/2 -translate-x-1/2 border-border bg-background text-foreground transition-[translate,scale,opacity] duration-200 hover:bg-muted hover:text-foreground data-[active=false]:pointer-events-none data-[active=false]:scale-95 data-[active=false]:opacity-0 data-[active=false]:duration-400 data-[active=false]:ease-[cubic-bezier(0.7,0,0.84,0)] data-[active=true]:translate-y-0 data-[active=true]:scale-100 data-[active=true]:opacity-100 data-[active=true]:ease-[cubic-bezier(0.23,1,0.32,1)] data-[direction=end]:bottom-4 data-[direction=end]:data-[active=false]:translate-y-full data-[direction=start]:top-4 data-[direction=start]:data-[active=false]:-translate-y-full rtl:translate-x-1/2 data-[direction=start]:[&_svg]:rotate-180",
        className,
      )}
      render={render ?? <Button variant={variant} size={size} />}
      {...props}
    >
      {children ?? (
        <>
          <ArrowDownIcon />
          <span className="sr-only">
            {t(direction === "end" ? "跳到最新消息" : "跳到最早消息")}
          </span>
        </>
      )}
    </MessageScrollerPrimitive.Button>
  );
}

export {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
};
