import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

interface ResizeDividerProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onResize: (clientX: number) => void;
  readonly onCommit: () => void;
  readonly onReset: () => void;
}

/** 通过指针或方向键调整分栏，双击恢复默认宽度；仅在拖拽期间禁用页面文本选择。 */
export function ResizeDivider({
  label,
  value,
  min,
  max,
  onResize,
  onCommit,
  onReset,
}: ResizeDividerProps) {
  const dragCleanup = useRef<(() => void) | null>(null);
  const stopDragging = () => {
    const cleanup = dragCleanup.current;
    dragCleanup.current = null;
    cleanup?.();
  };

  useEffect(() => () => dragCleanup.current?.(), []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === "ArrowLeft" ? -16 : event.key === "ArrowRight" ? 16 : 0;
    if (!delta) return;
    event.preventDefault();
    onResize(event.currentTarget.getBoundingClientRect().left + 4 + delta);
    onCommit();
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      title={`${label}，双击恢复默认宽度`}
      className="relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize touch-none bg-transparent outline-none select-none after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-ring after:opacity-0 after:content-[''] hover:after:opacity-100 focus-visible:after:opacity-100"
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary || event.button !== 0 || dragCleanup.current) return;
        event.preventDefault();
        const divider = event.currentTarget;
        const { ownerDocument } = divider;
        const root = ownerDocument.documentElement;
        const view = ownerDocument.defaultView;
        const pointerId = event.pointerId;
        divider.setPointerCapture(pointerId);
        root.classList.add("resizing-chat-columns");
        ownerDocument.getSelection()?.removeAllRanges();
        view?.addEventListener("blur", stopDragging);
        dragCleanup.current = () => {
          root.classList.remove("resizing-chat-columns");
          view?.removeEventListener("blur", stopDragging);
          if (divider.hasPointerCapture(pointerId)) divider.releasePointerCapture(pointerId);
        };
      }}
      onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        if (dragCleanup.current) onResize(event.clientX);
      }}
      onPointerUp={(event: PointerEvent<HTMLDivElement>) => {
        if (!dragCleanup.current) return;
        stopDragging();
        onResize(event.clientX);
        onCommit();
      }}
      onPointerCancel={stopDragging}
      onLostPointerCapture={stopDragging}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
    />
  );
}
