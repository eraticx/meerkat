import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

interface ResizeDividerProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly horizontal?: boolean;
  readonly onResize: (coordinate: number) => void;
  readonly onCommit?: () => void;
  readonly onReset: () => void;
}

/** 通过指针或方向键调整分栏，水平分隔条传递纵坐标，双击恢复默认尺寸。 */
export function ResizeDivider({
  label,
  value,
  min,
  max,
  horizontal = false,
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
    const previous = horizontal ? "ArrowUp" : "ArrowLeft";
    const next = horizontal ? "ArrowDown" : "ArrowRight";
    const delta = event.key === previous ? -16 : event.key === next ? 16 : 0;
    if (!delta) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    onResize((horizontal ? rect.top : rect.left) + 4 + delta);
    onCommit?.();
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={horizontal ? "horizontal" : "vertical"}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      title={horizontal ? label : `${label}，双击恢复默认宽度`}
      className={`relative z-10 shrink-0 touch-none bg-transparent outline-none select-none after:pointer-events-none after:absolute after:bg-ring after:opacity-0 after:content-[''] hover:after:opacity-100 focus-visible:after:opacity-100 ${horizontal ? "-my-1 h-2 cursor-row-resize after:inset-x-0 after:top-1/2 after:h-px" : "-mx-1 w-2 cursor-col-resize after:inset-y-0 after:left-1/2 after:w-px"}`}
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
        if (dragCleanup.current) onResize(horizontal ? event.clientY : event.clientX);
      }}
      onPointerUp={(event: PointerEvent<HTMLDivElement>) => {
        if (!dragCleanup.current) return;
        stopDragging();
        onResize(horizontal ? event.clientY : event.clientX);
        onCommit?.();
      }}
      onPointerCancel={stopDragging}
      onLostPointerCapture={stopDragging}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
    />
  );
}
