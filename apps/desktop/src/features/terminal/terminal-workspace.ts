import { useLayoutEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";
import type { Project } from "@meerkat/protocol";
import { getProjectContext } from "@/features/project/api/projects";
import { t } from "@/lib/i18n";
import type { TerminalSession, TerminalUpdate } from "./terminal-session";

interface Workspace {
  readonly key: string;
  readonly projectId: string;
  readonly directory: string;
}

/** 标签身份在原生端启动之前就已固定，避免异步结果落到另一标签。 */
interface TerminalTab {
  readonly key: string;
  readonly number: number;
  readonly pending: AbortController;
  readonly session?: TerminalSession;
  readonly status: "starting" | "running" | "exited" | "failed";
  readonly message?: string | null;
  readonly exitCode?: number;
}

interface Group extends Workspace {
  readonly tabs: readonly TerminalTab[];
  readonly active: string;
  readonly visible: boolean;
}

// 应用进程内持有，不放入聊天状态或持久化存储。只有当前可见的模拟器接入 DOM。
const useGroups = create<Record<string, Group>>(() => ({}));
const mutations = new Set<(scope: Workspace) => boolean>();

function directoryKey(path: string) {
  // 项目和工作树均返回规范路径。Windows 盘符路径及 UNC 路径统一分隔符和大小写。
  return /^[a-z]:[\\/]|^\\\\/iu.test(path) ? path.replaceAll("\\", "/").toLowerCase() : path;
}

function change(key: string, patch: Partial<Group>) {
  const group = useGroups.getState()[key];
  if (group) useGroups.setState({ [key]: { ...group, ...patch } });
}

function patchTab(
  key: string,
  tabKey: string,
  patch: TerminalUpdate & { session?: TerminalSession },
) {
  const group = useGroups.getState()[key];
  if (group)
    change(key, {
      tabs: group.tabs.map((item) => (item.key === tabKey ? { ...item, ...patch } : item)),
    });
}

function removeTab(key: string, tabKey: string) {
  const group = useGroups.getState()[key];
  if (!group) return;
  const index = group.tabs.findIndex((item) => item.key === tabKey);
  if (index < 0) return;
  const tabs = group.tabs.filter((item) => item.key !== tabKey);
  const next = tabs[Math.min(index, tabs.length - 1)];
  if (next) {
    change(key, { tabs, active: group.active === tabKey ? next.key : group.active });
  } else {
    const remaining = Object.entries(useGroups.getState()).filter(([id]) => id !== key);
    useGroups.setState(Object.fromEntries(remaining), true);
  }
}

/** 仅由用户点击或快捷键触发。在目录查询、代码分包加载完成后复核工作区和标签归属。 */
async function addTerminal(scope: Workspace, worktreePath: string | null) {
  if ([...mutations].some((matches) => matches(scope))) return;
  const { key, projectId, directory } = scope;
  const tabs = useGroups.getState()[key]?.tabs ?? [];
  const tab: TerminalTab = {
    key: crypto.randomUUID(),
    number: (tabs.at(-1)?.number ?? 0) + 1,
    status: "starting",
    pending: new AbortController(),
  };
  useGroups.setState({ [key]: { ...scope, tabs: [...tabs, tab], visible: true, active: tab.key } });
  const { signal } = tab.pending;
  const update = (patch: TerminalUpdate) => patchTab(key, tab.key, patch);
  try {
    const [context, { createTerminal }] = await Promise.all([
      getProjectContext(projectId, signal, worktreePath),
      import("./terminal-session"),
    ]);
    if (signal.aborted) return;
    if (!context.available || directoryKey(context.rootPath) !== directoryKey(directory)) {
      update({ status: "failed", message: "启动目录不可用，请重新选择项目或工作树。" });
      return;
    }
    patchTab(key, tab.key, { session: createTerminal(context.rootPath, update) });
  } catch {
    if (!signal.aborted)
      update({ status: "failed", message: "无法获取终端或项目信息，请检查工作位置和后端连接。" });
  }
}

const running = (tab: TerminalTab) => tab.status === "starting" || tab.status === "running";

async function closeTab(key: string, tab: TerminalTab) {
  const current = useGroups.getState()[key]?.tabs.find((item) => item.key === tab.key);
  if (!current) return;
  current.pending.abort();
  await current.session?.close();
  removeTab(key, tab.key);
}

/** 运行中标签需显式确认，已退出标签只释放滚动记录。 */
export async function requestTerminalClose(key: string, tab: TerminalTab) {
  try {
    if (
      running(tab) &&
      !(await confirm(t("结束终端 {number} 及其中运行的程序吗？", { number: tab.number }), {
        title: t("结束终端"),
        kind: "warning",
        okLabel: t("结束终端"),
        cancelLabel: t("取消"),
      }))
    )
      return;
    await closeTab(key, tab);
  } catch {
    patchTab(key, tab.key, { message: "无法结束终端，请重试。" });
  }
}

/**
 * 变更主目录或删除项目时按项目保护，物理移除工作树时按启动目录保护。
 * 从确认前到操作结束暂停匹配范围内的新建。取消返回 null，关闭失败时不执行变更。
 */
export async function withTerminalGuard<T>(
  target: { projectIds: readonly string[] } | { directory: string },
  action: () => Promise<T>,
): Promise<T | null> {
  const matches = (scope: Workspace) =>
    "projectIds" in target
      ? target.projectIds.includes(scope.projectId)
      : directoryKey(scope.directory) === directoryKey(target.directory);
  mutations.add(matches);
  try {
    const groups = Object.values(useGroups.getState()).filter(matches);
    const count = groups.flatMap((group) => group.tabs).filter(running).length;
    if (
      count &&
      !(await confirm(
        t("此操作会结束 {count} 个终端及其中运行的程序，并关闭相关标签。继续吗？", { count }),
        {
          title: t("结束终端"),
          kind: "warning",
          okLabel: t("结束并继续"),
          cancelLabel: t("取消"),
        },
      ))
    )
      return null;
    const closed = await Promise.allSettled(
      groups.flatMap((group) => group.tabs.map((tab) => closeTab(group.key, tab))),
    );
    if (closed.some((result) => result.status === "rejected"))
      throw new Error(t("无法结束终端，请重试。"));
    return await action();
  } finally {
    mutations.delete(matches);
  }
}

/**
 * 按项目 ID 和启动目录选择终端，不依赖聊天会话 ID。离开工作区只取消未提交到原生端的创建请求。
 * 浏览器、未选项目和视频项目返回 null，不注册快捷键。
 */
export function useTerminalWorkspace(project: Project | null, worktreePath: string | null) {
  const projectId = isTauri() && project?.type === "work" && !project.archived ? project.id : null;
  const directory = worktreePath ?? project?.rootPath ?? "";
  const key = projectId ? JSON.stringify([projectId, directoryKey(directory)]) : "";
  const group = useGroups((groups) => groups[key]);
  const add = () => {
    if (projectId) void addTerminal({ key, projectId, directory }, worktreePath);
  };
  const toggle = () => {
    const current = useGroups.getState()[key];
    if (!current) add();
    else change(key, { visible: !current.visible });
  };

  useLayoutEffect(
    () => () => {
      for (const tab of useGroups.getState()[key]?.tabs ?? []) {
        if (tab.status === "starting" && !tab.session) {
          tab.pending.abort();
          removeTab(key, tab.key);
        }
      }
    },
    [key],
  );

  useLayoutEffect(() => {
    if (!projectId) return;
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.code !== "Backquote" ||
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing ||
        event.keyCode === 229 ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggle();
    };
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [key, worktreePath]);

  if (!projectId) return null;
  return {
    group,
    add,
    toggle,
    activate: (active: string) => change(key, { active }),
    dismiss: (tabKey: string) => patchTab(key, tabKey, { message: null }),
  };
}

export type TerminalWorkspace = NonNullable<ReturnType<typeof useTerminalWorkspace>>;
