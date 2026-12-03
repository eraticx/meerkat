import { Copy, Group, ImagePlus, Trash2, Ungroup, Video } from "lucide-react";

import { Button } from "@/components/ui/button";

/** 画布内的浮动工具栏；可用状态和操作由工作区提供，不创建独立节点状态。 */
export function CanvasToolbar({
  ready,
  busy,
  nodeCount,
  selectedCount,
  onCreateImage,
  onCreateVideo,
  onCopy,
  onDelete,
  onGroup,
  onUngroup,
}: {
  readonly ready: boolean;
  readonly busy: boolean;
  readonly nodeCount: number;
  readonly selectedCount: number;
  readonly onCreateImage: () => void;
  readonly onCreateVideo: () => void;
  readonly onCopy: () => void;
  readonly onDelete: () => void;
  readonly onGroup: () => void;
  readonly onUngroup: () => void;
}) {
  const actions = [
    { label: "添加图片", icon: ImagePlus, disabled: !ready, onClick: onCreateImage },
    { label: "添加视频", icon: Video, disabled: !ready, onClick: onCreateVideo },
    { label: "复制", icon: Copy, disabled: !nodeCount || busy, onClick: onCopy },
    { label: "删除", icon: Trash2, disabled: !nodeCount, onClick: onDelete },
    { label: "分组", icon: Group, disabled: !nodeCount, onClick: onGroup },
    { label: "取消分组", icon: Ungroup, disabled: !selectedCount, onClick: onUngroup },
  ];
  return (
    <div
      role="toolbar"
      aria-label="画布操作"
      aria-orientation="vertical"
      className="absolute top-1/2 left-4 z-10 flex -translate-y-1/2 flex-col gap-1 rounded-xl border bg-card/95 p-1.5 shadow-md backdrop-blur-sm"
    >
      {actions.map(({ label, icon: Icon, disabled, onClick }, index) => (
        <Button
          key={label}
          size="icon"
          variant={index < 2 ? "secondary" : "ghost"}
          title={label}
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          <Icon />
        </Button>
      ))}
    </div>
  );
}
