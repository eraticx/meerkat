"use client";

import * as React from "react";
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";

import { cn } from "@/lib/utils";

/**
 * 悬浮滚动条：静止时隐藏，指针位于滚动区内或正在滚动时显现，不占用内容宽度。
 *
 * @param orientation 滚动条方向，默认纵向。
 * @returns 绝对定位在滚动区边缘的轨道与可拖拽滑块。
 */
function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Scrollbar>) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn(
        "flex touch-none p-px transition-opacity duration-150 select-none motion-reduce:transition-none",
        "pointer-events-none opacity-0 data-hovering:pointer-events-auto data-hovering:opacity-100 data-scrolling:pointer-events-auto data-scrolling:opacity-100",
        orientation === "vertical" && "h-full w-2 border-l border-l-transparent",
        orientation === "horizontal" && "h-2 flex-col border-t border-t-transparent",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.Thumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-muted-foreground/25 transition-colors hover:bg-muted-foreground/45 active:bg-muted-foreground/55"
      />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

/**
 * 提供不占位的统一纵向滚动区；原生滚动条由 Base UI 隐藏，改为悬浮轨道。
 *
 * @param viewportRef 需要真实滚动容器节点的场景（拖拽排序、滚动定位等）。
 * @param viewportProps 透传给滚动视口的事件与属性。
 * @param viewportClassName 滚动视口的附加类名。
 * @param contentClassName 内容容器的附加类名；纵向滚动默认覆盖 `min-width: fit-content`。
 * @returns 包含视口、内容与纵向滚动条的滚动区。
 */
function ScrollArea({
  className,
  children,
  contentClassName,
  viewportClassName,
  viewportProps,
  viewportRef,
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Root> & {
  viewportRef?: React.Ref<HTMLDivElement>;
  viewportProps?: React.ComponentProps<typeof ScrollAreaPrimitive.Viewport>;
  viewportClassName?: string;
  contentClassName?: string;
}) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative min-h-0 min-w-0", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={viewportRef}
        data-slot="scroll-area-viewport"
        className={cn(
          "size-full min-h-0 min-w-0 rounded-[inherit] outline-none",
          viewportClassName,
        )}
        {...viewportProps}
      >
        <ScrollAreaPrimitive.Content
          data-slot="scroll-area-content"
          className={cn("w-full min-w-0", contentClassName)}
          style={{ minWidth: 0 }}
        >
          {children}
        </ScrollAreaPrimitive.Content>
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
    </ScrollAreaPrimitive.Root>
  );
}

export { ScrollArea, ScrollBar, ScrollAreaPrimitive };
