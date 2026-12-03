import { useEffect, useRef, useState } from "react";
import { MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from "lucide-react";

import { useTranslation } from "@/lib/i18n";

/**
 * 展示项目置顶、编辑和删除动作，执行回调前关闭菜单。
 * @param props - 置顶和禁用状态，以及可用的项目操作回调。
 * @returns 菜单触发按钮及展开后的操作列表。
 */
export function ProjectActionMenu({
  disabled,
  pinned,
  onPin,
  onEdit,
  onDelete,
}: {
  readonly disabled: boolean;
  readonly pinned: boolean;
  readonly onPin: () => void;
  readonly onEdit?: (() => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    if (open) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [open]);

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        title={t("项目操作")}
        aria-label={t("项目操作")}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className="flex size-5 items-center justify-center rounded text-muted-foreground/80 hover:bg-background/80 hover:text-foreground"
      >
        <MoreHorizontal className="size-3.5" />
      </button>

      {open ? (
        <div className="absolute right-0 top-full mt-1 z-40 w-28 rounded-md border border-border bg-popover p-1 shadow-md text-popover-foreground text-xs animate-in fade-in-50 zoom-in-95">
          <button
            type="button"
            disabled={disabled}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded px-2 py-1.5 text-left hover:bg-muted"
            onClick={(event) => {
              event.stopPropagation();
              setOpen(false);
              onPin();
            }}
          >
            {pinned ? <PinOff className="size-3 shrink-0" /> : <Pin className="size-3 shrink-0" />}
            {t(pinned ? "取消置顶" : "置顶")}
          </button>
          {onEdit ? (
            <button
              type="button"
              disabled={disabled}
              className="flex w-full items-center gap-2 whitespace-nowrap rounded px-2 py-1.5 text-left hover:bg-muted"
              onClick={(event) => {
                event.stopPropagation();
                setOpen(false);
                onEdit();
              }}
            >
              <Pencil className="size-3 shrink-0" />
              {t("编辑")}
            </button>
          ) : null}
          {onDelete ? (
            <button
              type="button"
              disabled={disabled}
              className="flex w-full items-center gap-2 whitespace-nowrap rounded px-2 py-1.5 text-left text-destructive hover:bg-destructive/10"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                onDelete();
              }}
            >
              <Trash2 className="size-3 shrink-0" />
              {t("删除")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
