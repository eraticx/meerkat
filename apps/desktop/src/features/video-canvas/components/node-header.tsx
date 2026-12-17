import { LockKeyhole } from "lucide-react";
import type { ReactNode } from "react";

/**
 * 渲染画布节点上方的标题栏。
 * 通过父级 `.canvas-surface` 同步的 CSS 缩放变量在放大画布（zoom > 1）时做反向补偿，
 * 保持恒定的屏幕字号、图标大小与贴边间距；画布缩小时（zoom <= 1）随节点自然缩小以免遮挡相邻节点。
 */
export function CanvasNodeHeader({
  width,
  icon,
  title,
  meta,
  locked,
}: {
  /** 标题对齐的节点画布宽度（未乘视口缩放）。 */
  readonly width: number;
  /** 节点类型图标。 */
  readonly icon: ReactNode;
  /** 节点标题文本。 */
  readonly title: string;
  /** 可选的右侧补充信息（如图片分辨率）。 */
  readonly meta?: ReactNode;
  /** 节点当前是否因执行被锁定。 */
  readonly locked: boolean;
}) {
  return (
    <div
      className="pointer-events-none absolute bottom-full left-0 origin-bottom-left pb-2"
      style={{
        width: `calc(${width}px * var(--canvas-label-width-factor, 1))`,
        transform: "scale(var(--canvas-label-scale, 1))",
      }}
    >
      <div className="pointer-events-auto flex h-5 items-center gap-1.5 text-xs text-muted-foreground">
        {icon}
        <span className="min-w-0 flex-1 truncate" title={title}>
          {title}
        </span>
        {meta}
        {locked ? <LockKeyhole className="size-3 shrink-0" aria-label="节点被执行锁定" /> : null}
      </div>
    </div>
  );
}
