import { Popover } from "@base-ui/react/popover";
import { Circle, LoaderCircle } from "lucide-react";

import type { SessionView } from "@/features/session/state/session-store";
import { getSessionTaskProgress } from "@/features/session/state/session-task-state";
import { SessionTaskSteps } from "./session-task-steps";
import { t, useLocaleStore } from "@/lib/i18n";

/**
 * 展示当前 Run 已接管的任务进度；停止或暂停立即隐藏，无关消息不会恢复旧组。
 * @param props 当前会话表状态和停止意图；等待输入或审批时使用静态标识。
 */
export function SessionTodoList({
  view,
  isStopping,
}: {
  readonly view: SessionView | null;
  readonly isStopping: boolean;
}) {
  useLocaleStore((state) => state.locale);
  const state = getSessionTaskProgress(view, isStopping);
  if (!state) return null;
  const { group, running, waitingFor } = state;
  const activeTodos = group.todos.filter((todo) => todo.status !== "cancelled");
  const currentIndex = activeTodos.findIndex((todo) => todo.status === "in_progress");
  const total = activeTodos.length;
  const progress = `${currentIndex < 0 ? "—" : currentIndex + 1}/${total}`;
  const statusLabel = !running
    ? waitingFor === "input"
      ? t("等待你的回答")
      : waitingFor === "approval"
        ? t("等待审批")
        : t("等待执行")
    : currentIndex < 0
      ? t("等待执行，共 {total} 个任务", { total })
      : t("正在执行第 {current} 个任务，共 {total} 个", { current: currentIndex + 1, total });

  return (
    <div className="absolute bottom-[calc(100%+0.5rem)] left-1/2 z-20 -translate-x-1/2">
      <Popover.Root>
        <Popover.Trigger
          type="button"
          openOnHover
          delay={150}
          closeDelay={150}
          aria-label={`${t("查看任务列表与进度")}：${statusLabel}`}
          className="flex h-7 min-w-12 items-center justify-center gap-1.5 rounded-full border border-border/80 bg-popover px-3 text-xs font-medium text-popover-foreground shadow-sm outline-none transition-colors tabular-nums hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 data-popup-open:bg-muted"
        >
          {running && currentIndex >= 0 ? (
            <LoaderCircle aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />
          ) : (
            <Circle aria-hidden="true" className="size-3.5 shrink-0" />
          )}
          <span aria-hidden="true">{progress}</span>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner
            side="top"
            align="center"
            sideOffset={8}
            collisionPadding={8}
            collisionAvoidance={{ side: "none", align: "shift" }}
            className="z-50 outline-hidden"
          >
            <Popover.Popup
              initialFocus={(interactionType) => interactionType === "keyboard"}
              finalFocus={(interactionType) => interactionType === "keyboard"}
              aria-label={t("任务列表")}
              className="flex max-h-[min(20rem,var(--available-height))] w-96 max-w-[calc(100vw-1rem)] flex-col rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-md outline-hidden"
            >
              <div className="mb-2 text-xs font-medium">
                <div>{group.title}</div>
                <div className="mt-1 text-muted-foreground">{statusLabel}</div>
              </div>
              <div
                tabIndex={0}
                className="min-h-0 overflow-y-auto overscroll-contain rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <SessionTaskSteps todos={group.todos} running={running} />
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
