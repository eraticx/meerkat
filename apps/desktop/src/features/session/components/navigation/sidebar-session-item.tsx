import { useEffect, useRef, useState } from "react";
import {
  Archive,
  Folder,
  LoaderCircle,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import type { Session } from "@meerkat/protocol";
import { SidebarTooltip } from "./sidebar-tooltip";
import { useSessionNotificationStore } from "@/features/session/state/session-notification-store";
import { useTranslation } from "@/lib/i18n";

/**
 * 共享普通会话行与置顶条目的选择、运行、未读和操作；有来源副标题时不参与拖拽排序。
 */
export function SidebarSessionItem({
  session,
  isSelected,
  isRunning,
  disabled,
  onSelect,
  onRename,
  onDelete,
  onArchive,
  onPin,
  sourceLabel,
  nested = false,
  dragDisabled = disabled,
  isDragging = false,
}: {
  readonly session: Session;
  readonly isSelected: boolean;
  /** 会话任务尚未结束，包括等待用户确认的阶段。 */
  readonly isRunning: boolean;
  readonly disabled: boolean;
  readonly onSelect: (sessionId: string) => void;
  readonly onRename: (sessionId: string, currentName: string | null) => void;
  readonly onDelete: (sessionId: string) => void;
  readonly onArchive: (sessionId: string) => void;
  /** 保存全局置顶状态；归属和手动顺序保持不变。 */
  readonly onPin: (sessionId: string, pinned: boolean) => void;
  /** 顶部置顶展示的来源名称；提供时启用两行布局并移除拖拽元数据。 */
  readonly sourceLabel?: string;
  readonly nested?: boolean;
  /** 搜索或列表变更时暂停名称拖拽，选择会话仍可用。 */
  readonly dragDisabled?: boolean;
  readonly isDragging?: boolean;
}) {
  const { t } = useTranslation();
  const isPinnedView = sourceLabel !== undefined;
  const canDrag = !isPinnedView && !dragDisabled;
  const sessionName = session.name ?? t("未命名会话");
  const unreadCount = useSessionNotificationStore(
    (state) => state.unreadCounts[session.sessionId] ?? 0,
  );
  return (
    <div
      data-sidebar-session-id={session.sessionId}
      data-sidebar-sort-id={isPinnedView ? undefined : session.sessionId}
      data-sidebar-sort-kind={isPinnedView ? undefined : "session"}
      data-sidebar-sort-group={isPinnedView ? undefined : (session.projectId ?? "standalone")}
      data-sidebar-sort-pinned={isPinnedView ? undefined : session.pinned}
      className={`group relative flex ${isPinnedView ? "h-14" : "h-8"} items-center rounded-md pr-2 text-sm transition-colors ${
        isDragging ? "opacity-40" : ""
      } ${nested ? "pl-8" : "pl-2"} ${
        isSelected
          ? "bg-[#faecd8] font-medium text-neutral-900 dark:bg-[#423a31] dark:text-[#f8ede0]"
          : "text-sidebar-foreground/75 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground"
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start">
        <button
          type="button"
          data-sidebar-drag-handle={canDrag ? "" : undefined}
          title={
            isPinnedView
              ? sessionName
              : dragDisabled && !disabled
                ? "清空搜索后可拖动排序"
                : "按住拖动排序"
          }
          onClick={() => onSelect(session.sessionId)}
          className={`flex min-w-0 flex-1 flex-col items-stretch gap-0.5 text-left ${canDrag ? "cursor-grab active:cursor-grabbing" : ""}`}
        >
          <span className="min-h-5 truncate leading-5">{sessionName}</span>
          {isPinnedView ? (
            <span className="flex min-w-0 items-center gap-1 text-xs leading-4 font-normal text-muted-foreground">
              {session.projectId === null ? (
                <MessageSquare aria-hidden="true" className="size-3 shrink-0" />
              ) : (
                <Folder aria-hidden="true" className="size-3 shrink-0" />
              )}
              <span className="truncate" title={sourceLabel}>
                {sourceLabel}
              </span>
            </span>
          ) : null}
        </button>

        {/* 右侧状态与操作栏与首行会话名称等高对齐，保证单行与置顶两行布局下 loading 均以名称居中。 */}
        <div className="flex h-5 shrink-0 items-center gap-0.5">
          {unreadCount > 0 ? (
            <span
              role="img"
              aria-label={t("{count} 条未读消息", { count: unreadCount })}
              title={t("{count} 条未读消息", { count: unreadCount })}
              className="mr-1 size-1.5 shrink-0 rounded-full bg-blue-500"
            />
          ) : null}
          <div className="relative flex size-5 shrink-0 items-center justify-center">
            {isRunning ? (
              <span
                role="status"
                aria-label="会话运行中"
                className="pointer-events-none absolute inset-0 flex items-center justify-center text-muted-foreground/80 transition-opacity group-hover:opacity-0 group-has-[:focus-visible]:opacity-0"
              >
                <LoaderCircle
                  aria-hidden="true"
                  className="size-3.5 animate-spin motion-reduce:animate-none"
                />
              </span>
            ) : null}
            <SidebarTooltip
              label="归档对话"
              trigger={
                <button
                  type="button"
                  aria-label={`归档对话 ${session.name ?? "未命名会话"}`}
                  disabled={disabled}
                  onClick={() => onArchive(session.sessionId)}
                  className="relative flex size-5 items-center justify-center rounded text-muted-foreground/80 opacity-0 transition-opacity group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 hover:bg-background/80 hover:text-foreground"
                >
                  <Archive className="size-3.5" />
                </button>
              }
            />
          </div>
          <SidebarTooltip
            label={t(session.pinned ? "取消置顶" : "置顶")}
            trigger={
              <button
                type="button"
                aria-label={t(session.pinned ? "取消置顶对话 {name}" : "置顶对话 {name}", {
                  name: sessionName,
                })}
                aria-pressed={session.pinned}
                disabled={disabled}
                onClick={(event) => {
                  event.stopPropagation();
                  onPin(session.sessionId, !session.pinned);
                }}
                className="flex size-5 items-center justify-center rounded text-muted-foreground/80 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-background/80 hover:text-foreground"
              >
                {session.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
              </button>
            }
          />
          <div className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <SessionActionMenu
              disabled={disabled}
              pinned={session.pinned}
              onPin={() => onPin(session.sessionId, !session.pinned)}
              onRename={() => onRename(session.sessionId, session.name)}
              onDelete={() => onDelete(session.sessionId)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 会话操作弹出菜单组件。
 */
function SessionActionMenu({
  disabled,
  pinned,
  onPin,
  onRename,
  onDelete,
}: {
  readonly disabled: boolean;
  readonly pinned: boolean;
  readonly onPin: () => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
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
      <SidebarTooltip
        label="会话操作"
        trigger={
          <button
            type="button"
            aria-label="会话操作"
            disabled={disabled}
            onClick={(e) => {
              e.stopPropagation();
              setOpen((prev) => !prev);
            }}
            className="flex size-5 items-center justify-center rounded text-muted-foreground/80 hover:bg-background/80 hover:text-foreground"
          >
            <MoreHorizontal className="size-3.5" />
          </button>
        }
      />

      {open ? (
        <div className="absolute right-0 top-full mt-1 z-40 w-28 rounded-md border border-border bg-popover p-1 shadow-md text-popover-foreground text-xs animate-in fade-in-50 zoom-in-95">
          <button
            type="button"
            disabled={disabled}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent hover:text-accent-foreground"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onPin();
            }}
          >
            {pinned ? <PinOff className="size-3" /> : <Pin className="size-3" />}
            {t(pinned ? "取消置顶" : "置顶")}
          </button>
          <button
            type="button"
            disabled={disabled}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent hover:text-accent-foreground"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onRename();
            }}
          >
            <Pencil className="size-3" />
            重命名
          </button>
          <button
            type="button"
            disabled={disabled}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-destructive hover:bg-destructive/10"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onDelete();
            }}
          >
            <Trash2 className="size-3" />
            删除
          </button>
        </div>
      ) : null}
    </div>
  );
}
