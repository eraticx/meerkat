import { Menu } from "@base-ui/react/menu";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, GitFork, Laptop, LoaderCircle, Plus, Settings2 } from "lucide-react";
import type { Project } from "@meerkat/protocol";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { useProjectWorktrees } from "@/features/project/hooks/use-project-worktrees";
import { CreateWorktreeDialog } from "./create-worktree-dialog";
import { ManageWorktreesDialog } from "./manage-worktrees-dialog";

const itemClass =
  "flex cursor-default items-center gap-2 rounded-lg px-3 py-2 text-xs outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-50";

/** Compact execution-location selector placed between the project and actual Git branch. */
export function WorktreeLocationMenu({
  workspace,
  project,
  disabled,
}: {
  readonly workspace: SessionWorkspace;
  readonly project: Project;
  readonly disabled: boolean;
}) {
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<"create" | "manage" | null>(null);
  const { data, error, loading, refresh } = useProjectWorktrees(
    project.id,
    open || dialog !== null,
  );
  const selected = workspace.worktreePath;
  const select = (path: string | null) => {
    void workspace.changeWorktree(path).catch(() => undefined);
  };
  return (
    <>
      <Menu.Root modal={false} open={open && !disabled} onOpenChange={setOpen} disabled={disabled}>
        <Menu.Trigger
          type="button"
          disabled={disabled}
          aria-label="选择工作位置"
          title={selected ?? project.rootPath}
          className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 data-popup-open:bg-muted/60"
        >
          {selected ? <GitFork className="size-4" /> : <Laptop className="size-4" />}
          <span>{selected ? "工作树" : "本地"}</span>
          <ChevronDown className="size-3 opacity-60" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            className="z-50 outline-hidden"
          >
            <Menu.Popup className="max-h-[min(24rem,var(--available-height))] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-md outline-hidden">
              {/* GroupLabel requires its parent Group to provide the label context. */}
              <Menu.Group>
                <Menu.GroupLabel className="px-3 py-2 text-xs text-muted-foreground">
                  工作位置
                </Menu.GroupLabel>
                <Menu.Item className={itemClass} onClick={() => select(null)}>
                  <Laptop className="size-4" />
                  <span>本地</span>
                  {!selected ? <Check className="ml-auto size-4" /> : null}
                </Menu.Item>
                <Menu.Item
                  disabled={!data?.supported || loading}
                  className={itemClass}
                  onClick={() => setDialog("create")}
                >
                  <Plus className="size-4" />
                  新建工作树
                </Menu.Item>
              </Menu.Group>
              {loading ? (
                <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                  <LoaderCircle className="size-3 animate-spin" />
                  读取工作树…
                </p>
              ) : null}
              {error || data?.reason ? (
                <p
                  role={error ? "alert" : undefined}
                  className="px-3 py-2 text-xs text-muted-foreground"
                >
                  {error ?? data?.reason}
                </p>
              ) : null}
              {error ? (
                <Menu.Item
                  className={itemClass}
                  closeOnClick={false}
                  onClick={() => void refresh()}
                >
                  重新读取
                </Menu.Item>
              ) : null}
              {data?.supported ? (
                <>
                  <Menu.Separator className="my-1 h-px bg-border" />
                  {data.worktrees
                    .filter((item) => item.path !== project.rootPath)
                    .map((item) => (
                      <Menu.Item
                        key={item.path}
                        label={item.branch ?? "分离 HEAD"}
                        disabled={!item.available || item.prunable}
                        className={itemClass}
                        onClick={() => select(item.path)}
                      >
                        <GitFork className="size-4 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">
                            {item.branch ?? "分离 HEAD"}
                            {item.locked ? " · 已锁定" : ""}
                          </span>
                          <span
                            title={item.path}
                            className="mt-0.5 block truncate text-[11px] text-muted-foreground"
                          >
                            {!item.available || item.prunable ? "不可用 · " : ""}
                            {item.path}
                          </span>
                        </span>
                        {selected === item.path ? <Check className="size-4 shrink-0" /> : null}
                      </Menu.Item>
                    ))}
                  <Menu.Item className={itemClass} onClick={() => setDialog("manage")}>
                    <Settings2 className="size-4" />
                    管理工作树
                  </Menu.Item>
                </>
              ) : null}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {dialog === "create" && data ? (
        <CreateWorktreeDialog
          projectId={project.id}
          worktreePath={selected}
          suggestedPath={data.suggestedPath}
          onClose={() => setDialog(null)}
          onCreated={async (worktree) => {
            await refresh();
            if (live.current) await workspace.changeWorktree(worktree.path);
          }}
        />
      ) : null}
      {dialog === "manage" && data ? (
        <ManageWorktreesDialog
          projectId={project.id}
          worktrees={data.worktrees}
          loading={loading}
          listError={error}
          refresh={refresh}
          onClose={() => setDialog(null)}
          onRemoved={async (path) => {
            if (selected === path && !workspace.selectedSessionId) {
              workspace.setError("工作树已删除，草稿工作位置已切回本地。");
              await workspace.changeWorktree(null);
            }
          }}
        />
      ) : null}
    </>
  );
}
