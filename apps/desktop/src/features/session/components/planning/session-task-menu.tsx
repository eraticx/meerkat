import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { ArrowLeft, ClipboardList, LoaderCircle, RefreshCw } from "lucide-react";
import type { TaskGroupStatus } from "@meerkat/protocol";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { useSessionTaskGroups } from "@/features/session/hooks/use-session-task-groups";
import { getSessionTaskProgress } from "@/features/session/state/session-task-state";
import { SessionTaskSteps } from "./session-task-steps";
import { t, useLocaleStore } from "@/lib/i18n";

/** 会话内按需查看任务组；继续操作仅填入明确目标的草稿，由用户发送后执行。 */
export function SessionTaskMenu({ workspace }: { readonly workspace: SessionWorkspace }) {
  const locale = useLocaleStore((state) => state.locale);
  const [open, setOpen] = useState(false);
  const group = workspace.view?.currentTaskGroup;
  const changeKey = JSON.stringify([
    group?.groupId,
    group?.revision,
    workspace.view?.historyLeafId,
    workspace.navigationEpoch,
  ]);
  const state = useSessionTaskGroups(workspace.selectedSessionId, open, changeKey);
  const progress = getSessionTaskProgress(workspace.view, workspace.isStopping);
  const detail = state.detail;
  const canResume =
    detail &&
    (detail.status === "paused" || detail.status === "active") &&
    !workspace.view?.isActive &&
    !workspace.isMutating;
  const resume = () => {
    if (!canResume || !detail) return;
    const request = t(
      "请继续任务「{title}」（任务组：{groupId}）。先读取最新任务进度，再从中断处继续。",
      { title: detail.title, groupId: detail.groupId },
    );
    workspace.setDraft([workspace.draft.trimEnd(), request].filter(Boolean).join("\n\n"));
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        title={t("任务")}
        aria-label={t("任务")}
        disabled={!workspace.selectedSessionId}
        className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 data-popup-open:bg-muted"
      >
        <ClipboardList className="size-4" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          className="z-50"
        >
          <Popover.Popup
            aria-label={t("会话任务")}
            className="flex max-h-[min(32rem,var(--available-height))] w-96 max-w-[calc(100vw-1rem)] flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-md outline-hidden"
          >
            <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
              {state.selectedId ? (
                <button
                  type="button"
                  aria-label={t("返回任务列表")}
                  onClick={() => state.setSelectedId(null)}
                  className="rounded p-1 hover:bg-muted"
                >
                  <ArrowLeft className="size-3.5" />
                </button>
              ) : null}
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {detail?.title ?? t("会话任务")}
              </span>
              <button
                type="button"
                aria-label={t("重新加载")}
                onClick={state.reload}
                className="rounded p-1 hover:bg-muted"
              >
                <RefreshCw className="size-3.5" />
              </button>
            </div>
            <div className="min-h-0 overflow-y-auto overscroll-contain p-3">
              {state.error ? (
                <p role="alert" className="mb-3 text-xs text-destructive">
                  {state.error}
                </p>
              ) : null}
              {state.selectedId ? (
                state.loadingDetail ? (
                  <LoadingTasks />
                ) : detail ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span>{taskStatus(detail.status)}</span>
                      <time dateTime={detail.updatedAt}>
                        {new Date(detail.updatedAt).toLocaleString(locale)}
                      </time>
                    </div>
                    <SessionTaskSteps
                      todos={detail.todos}
                      running={progress?.group.groupId === detail.groupId && progress.running}
                    />
                    {detail.status === "active" || detail.status === "paused" ? (
                      <button
                        type="button"
                        disabled={!canResume}
                        onClick={resume}
                        className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-40"
                      >
                        {t("继续此任务")}
                      </button>
                    ) : null}
                  </div>
                ) : null
              ) : (
                <>
                  {!state.page && state.loading ? <LoadingTasks /> : null}
                  {state.page?.taskGroups.length === 0 ? (
                    <p className="py-4 text-center text-xs text-muted-foreground">
                      {t("暂无任务组")}
                    </p>
                  ) : null}
                  <ul className="space-y-1">
                    {state.page?.taskGroups.map((item) => (
                      <li key={item.groupId}>
                        <button
                          type="button"
                          onClick={() => state.setSelectedId(item.groupId)}
                          className="w-full rounded-md px-2 py-2 text-left hover:bg-muted"
                        >
                          <div className="text-xs font-medium break-words">{item.title}</div>
                          <div className="mt-1 flex justify-between gap-2 text-xs text-muted-foreground">
                            <span>{taskStatus(item.status)}</span>
                            <time dateTime={item.updatedAt}>
                              {new Date(item.updatedAt).toLocaleString(locale)}
                            </time>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {state.page?.nextCursor ? (
                    <button
                      type="button"
                      disabled={state.loading}
                      onClick={() => void state.loadMore()}
                      className="mt-2 w-full rounded-md py-1.5 text-xs hover:bg-muted disabled:opacity-40"
                    >
                      {state.loading ? t("正在加载任务") : t("加载更多任务")}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function LoadingTasks() {
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground"
    >
      <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
      {t("正在加载任务")}
    </div>
  );
}

function taskStatus(status: TaskGroupStatus): string {
  return status === "active"
    ? t("当前任务")
    : status === "paused"
      ? t("已暂停")
      : status === "completed"
        ? t("已完成")
        : t("已取消");
}
