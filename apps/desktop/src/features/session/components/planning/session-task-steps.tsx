import { Ban, Check, Circle, LoaderCircle } from "lucide-react";
import type { SessionTodo } from "@meerkat/protocol";
import { t } from "@/lib/i18n";

/** 展示持久化步骤；只有实际运行时播放动画，暂停组保留中断位置。 */
export function SessionTaskSteps({
  todos,
  running = false,
}: {
  readonly todos: readonly SessionTodo[];
  readonly running?: boolean;
}) {
  return (
    <ul aria-label={t("任务列表")} className="space-y-2 text-xs">
      {todos.map((todo) => {
        const Icon =
          todo.status === "completed"
            ? Check
            : todo.status === "in_progress"
              ? LoaderCircle
              : todo.status === "cancelled"
                ? Ban
                : Circle;
        const statusLabel =
          todo.status === "completed"
            ? t("已完成")
            : todo.status === "in_progress"
              ? t("进行中")
              : todo.status === "cancelled"
                ? t("已取消")
                : t("等待执行");
        return (
          <li key={todo.content} className="flex min-w-0 items-start gap-2 py-0.5">
            <Icon
              aria-hidden="true"
              className={`mt-0.5 size-3.5 shrink-0 ${todo.status === "completed" ? "text-emerald-600 dark:text-emerald-400" : todo.status === "in_progress" ? `${running ? "animate-spin " : ""}text-amber-600 dark:text-amber-400` : "text-muted-foreground"}`}
            />
            <span
              className={`min-w-0 break-words ${todo.status === "cancelled" ? "text-muted-foreground line-through" : ""}`}
            >
              <span className="sr-only">{statusLabel}：</span>
              {todo.content}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
