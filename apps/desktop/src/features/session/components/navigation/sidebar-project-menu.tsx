import { useRef } from "react";
import { MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTranslation } from "@/lib/i18n";

/**
 * 展示当前项目的置顶、编辑和删除操作。
 * @param props 项目名称、置顶和禁用状态，以及可用的操作回调。
 * @returns 可通过键盘或指针操作的项目菜单。
 */
export function ProjectActionMenu({
  projectName,
  disabled,
  pinned,
  onPin,
  onEdit,
  onDelete,
}: {
  readonly projectName: string;
  readonly disabled: boolean;
  readonly pinned: boolean;
  readonly onPin: () => void;
  readonly onEdit?: (() => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const openDialog = (action: () => void) => {
    // 先返回触发器，让弹窗关闭时能恢复到仍在页面中的焦点。
    triggerRef.current?.focus({ preventScroll: true });
    action();
  };

  return (
    <DropdownMenu modal={false} disabled={disabled}>
      <DropdownMenuTrigger
        ref={triggerRef}
        render={<Button variant="ghost" size="icon-xs" />}
        title={t("项目操作")}
        aria-label={t("{name}的菜单", { name: projectName })}
        className="text-muted-foreground/80 hover:text-foreground"
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max">
        <DropdownMenuItem onClick={onPin}>
          {pinned ? <PinOff /> : <Pin />}
          {t(pinned ? "取消置顶" : "置顶")}
        </DropdownMenuItem>
        {onEdit ? (
          <DropdownMenuItem onClick={() => openDialog(onEdit)}>
            <Pencil />
            {t("编辑")}
          </DropdownMenuItem>
        ) : null}
        {onDelete ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => openDialog(onDelete)}>
              <Trash2 />
              {t("删除项目")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
