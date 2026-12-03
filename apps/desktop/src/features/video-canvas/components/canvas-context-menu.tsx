import type { MouseEvent, ReactNode } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { AudioLines, ChevronRight, Image, SquarePlay, Type } from "lucide-react";

const POPUP_CLASS_NAME =
  "min-w-56 rounded-2xl border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none";
const ITEM_CLASS_NAME =
  "flex w-full cursor-default items-center gap-3 rounded-xl px-3 py-2 text-sm outline-none select-none data-disabled:text-muted-foreground data-disabled:opacity-60 data-highlighted:bg-accent data-highlighted:text-accent-foreground data-popup-open:bg-accent";
const SHORTCUT_CLASS_NAME = "ml-auto pl-6 text-xs tracking-widest text-muted-foreground";

/**
 * 画布空白处的右键菜单。
 * @param disabled 画布未就绪时禁用，右键回落为无操作。
 * @param shouldOpen 判断本次右键是否打开菜单；返回 false 时不打开（例如落在节点或连线上）。
 *   调用方可在此记录右键位置供后续创建使用。
 * @param onCreateImage 选择“图片”时按已记录坐标创建。
 * @param onCreateVideo 选择“视频”时按已记录坐标创建。
 */
export function CanvasContextMenu({
  disabled,
  shouldOpen,
  onCreateImage,
  onCreateVideo,
  children,
}: {
  readonly disabled: boolean;
  readonly shouldOpen: (event: MouseEvent<HTMLDivElement>) => boolean;
  readonly onCreateImage: () => void;
  readonly onCreateVideo: () => void;
  readonly children: ReactNode;
}) {
  const nodeItems = [
    { label: "文本", icon: Type, onClick: undefined },
    { label: "图片", icon: Image, onClick: onCreateImage },
    { label: "视频", icon: SquarePlay, onClick: onCreateVideo },
    { label: "音频", icon: AudioLines, onClick: undefined },
  ];
  // 粘贴与撤销/重做历史暂未实现，仅展示入口和快捷键提示。
  const historyItems = [
    { label: "粘贴", shortcut: "⌘ V" },
    { label: "重做", shortcut: "⌘ ⇧ Z" },
    { label: "撤销", shortcut: "⌘ Z" },
  ];
  return (
    <ContextMenu.Root disabled={disabled}>
      <ContextMenu.Trigger
        className="h-full w-full"
        onContextMenu={(event) => {
          if (!shouldOpen(event)) event.preventBaseUIHandler();
        }}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50 outline-hidden" collisionPadding={8}>
          <ContextMenu.Popup className={POPUP_CLASS_NAME}>
            <ContextMenu.SubmenuRoot>
              <ContextMenu.SubmenuTrigger className={ITEM_CLASS_NAME}>
                新建节点
                <ChevronRight className="ml-auto size-4 text-muted-foreground" />
              </ContextMenu.SubmenuTrigger>
              <ContextMenu.Portal>
                <ContextMenu.Positioner
                  className="z-50 outline-hidden"
                  sideOffset={8}
                  alignOffset={-6}
                  collisionPadding={8}
                >
                  <ContextMenu.Popup className={POPUP_CLASS_NAME}>
                    <ContextMenu.Group>
                      <ContextMenu.GroupLabel className="px-3 pt-1.5 pb-1 text-xs text-muted-foreground">
                        添加节点
                      </ContextMenu.GroupLabel>
                      {nodeItems.map(({ label, icon: Icon, onClick }) => (
                        <ContextMenu.Item
                          key={label}
                          label={label}
                          disabled={!onClick}
                          className={ITEM_CLASS_NAME}
                          onClick={onClick}
                        >
                          <Icon className="size-4 shrink-0" />
                          {label}
                        </ContextMenu.Item>
                      ))}
                    </ContextMenu.Group>
                  </ContextMenu.Popup>
                </ContextMenu.Positioner>
              </ContextMenu.Portal>
            </ContextMenu.SubmenuRoot>
            <ContextMenu.Separator className="mx-3 my-1.5 h-px bg-border" />
            {historyItems.map(({ label, shortcut }) => (
              <ContextMenu.Item key={label} label={label} disabled className={ITEM_CLASS_NAME}>
                {label}
                <span className={SHORTCUT_CLASS_NAME}>{shortcut}</span>
              </ContextMenu.Item>
            ))}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
