import { t, useLocaleStore } from "@/lib/i18n";
import type { SessionToolView } from "@/features/session/state/session-store";

type ToolIcon = "file" | "edit" | "search" | "folder" | "terminal" | "web" | "tool";

/** 已知工具的展示文案；failed 仅用于结果明确标记为失败的调用。 */
interface ToolKind {
  readonly category: string;
  readonly running: string;
  readonly completed: string;
  readonly failed?: string;
  readonly targetKey: string;
  readonly icon: ToolIcon;
}

const TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
  request_user_input: {
    category: "澄清问答",
    running: "等待用户回答",
    completed: "问答已结束",
    failed: "问答未完成",
    targetKey: "",
    icon: "tool",
  },
  codemode: {
    category: "脚本编排",
    running: "正在执行脚本",
    completed: "脚本执行完成",
    failed: "脚本执行失败",
    targetKey: "",
    icon: "terminal",
  },
  read_plan: {
    category: "计划读取",
    running: "正在读取计划",
    completed: "已读取计划",
    failed: "计划读取失败",
    targetKey: "planId",
    icon: "file",
  },
  write_plan: {
    category: "计划保存",
    running: "正在保存计划",
    completed: "已保存计划",
    failed: "计划保存失败",
    targetKey: "title",
    icon: "edit",
  },
  read: {
    category: "文件读取",
    running: "正在读取文件",
    completed: "已读取文件",
    failed: "文件读取失败",
    targetKey: "path",
    icon: "file",
  },
  write: {
    category: "文件写入",
    running: "正在写入文件",
    completed: "已写入文件",
    failed: "文件写入失败",
    targetKey: "path",
    icon: "edit",
  },
  edit: {
    category: "文件编辑",
    running: "正在编辑文件",
    completed: "已编辑文件",
    failed: "文件编辑失败",
    targetKey: "path",
    icon: "edit",
  },
  grep: {
    category: "代码搜索",
    running: "正在搜索代码",
    completed: "已搜索代码",
    failed: "代码搜索失败",
    targetKey: "pattern",
    icon: "search",
  },
  find: {
    category: "文件搜索",
    running: "正在搜索文件",
    completed: "已搜索文件",
    failed: "文件搜索失败",
    targetKey: "pattern",
    icon: "search",
  },
  ls: {
    category: "目录查看",
    running: "正在列出目录",
    completed: "已列出目录",
    failed: "目录查看失败",
    targetKey: "path",
    icon: "folder",
  },
  bash: {
    category: "命令执行",
    running: "正在运行命令",
    completed: "已运行命令",
    failed: "命令执行失败",
    targetKey: "command",
    icon: "terminal",
  },
  websearch: {
    category: "网页搜索",
    running: "正在搜索网页",
    completed: "已搜索网页",
    failed: "网页搜索失败",
    targetKey: "query",
    icon: "web",
  },
  webfetch: {
    category: "网页读取",
    running: "正在读取网页",
    completed: "已读取网页",
    failed: "网页读取失败",
    targetKey: "url",
    icon: "web",
  },
};

function readCompactArg(tool: SessionToolView, key: string): string | null {
  if (!key || typeof tool.args !== "object" || tool.args === null || Array.isArray(tool.args)) {
    return null;
  }
  const value = (tool.args as Record<string, unknown>)[key];
  if (typeof value !== "string") return null;
  const compact = value.replace(/\s+/g, " ").trim();
  return compact || null;
}

function toolTarget(tool: SessionToolView, key: string): string | null {
  const value = readCompactArg(tool, key);
  return value ? value.slice(0, 120) : null;
}

/**
 * Extracts optional search scope (`path` and `glob`) for `grep` / `find` headers,
 * omitting default workspace root values such as `.` or `./`.
 */
function toolScope(tool: SessionToolView): string | null {
  const name = tool.toolName.toLowerCase();
  if (name !== "grep" && name !== "find") return null;
  const rawPath = readCompactArg(tool, "path");
  const normalizedPath = rawPath ? rawPath.replace(/^(?:\.[/\\])+/u, "") : "";
  const path = normalizedPath && normalizedPath !== "." ? normalizedPath : null;
  const glob = name === "grep" ? readCompactArg(tool, "glob") : null;
  const parts = [path, glob].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" · ").slice(0, 160) : null;
}

type ToolPresentation = {
  label: string;
  target: string | null;
  scope?: string | null;
  category: string;
  icon: ToolIcon;
};

function listSeparator(): string {
  return useLocaleStore.getState().locale === "en" ? ", " : "、";
}

/**
 * 用脚本内部真实子调用描述 codemode 调用，避免父行只显示固定文案。
 * @param tool 带 children 的脚本调用；无子调用时返回 null，由调用方回退默认文案。
 * @param active 当前轮是否仍在执行；仅 active 时才展示正在运行的子操作。
 * @param category 已本地化的父调用类别。
 * @return 运行中返回最近运行的子操作；结束后返回按类别聚合的计数和首个子调用目标。
 */
function presentScriptChildren(
  tool: SessionToolView,
  active: boolean,
  category: string,
): ToolPresentation | null {
  const children = tool.children ?? [];
  if (!children.length) return null;
  const childActive = active && tool.status !== "completed";
  if (childActive) {
    const current = children.findLast((child) => child.status === "running");
    if (!current) return null;
    const { label, target, scope } = presentTool(current, true);
    return { label, target, ...(scope ? { scope } : {}), category, icon: "terminal" };
  }
  const counts = new Map<string, number>();
  for (const child of children) {
    const childCategory = presentTool(child, false).category;
    counts.set(childCategory, (counts.get(childCategory) ?? 0) + 1);
  }
  const summary = [...counts]
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(listSeparator());
  const prefix =
    tool.isError === true ? t("脚本执行失败") : tool.isError === false ? t("脚本") : null;
  const firstTarget = children
    .map((child) => presentTool(child, false).target)
    .find((target): target is string => Boolean(target));
  const target = firstTarget
    ? children.length > 1
      ? t("{target} 等 {count} 项", { target: firstTarget, count: children.length })
      : firstTarget
    : null;
  return {
    label: prefix ? `${prefix} · ${summary}` : summary,
    target,
    category,
    icon: "terminal",
  };
}

/** Describes one call from its actual name, arguments and lifecycle without inferring success. */
export function presentTool(tool: SessionToolView, active: boolean): ToolPresentation {
  const kind = TOOL_KINDS[tool.toolName.toLowerCase()];
  if (!kind) {
    const label =
      active && tool.status === "preparing"
        ? t("正在生成工具参数")
        : active && tool.status === "running"
          ? t("正在调用工具")
          : active && tool.status === "pending"
            ? t("等待调用工具")
            : tool.status === "completed" && tool.isError === true
              ? t("工具调用失败")
              : tool.status === "completed"
                ? t("已调用工具")
                : t("工具结果未记录");
    return { label, target: tool.toolName, category: t("工具调用"), icon: "tool" };
  }
  const category = t(kind.category);
  if (tool.toolName.toLowerCase() === "codemode" && tool.status !== "preparing") {
    const script = presentScriptChildren(tool, active, category);
    if (script) return script;
  }
  const label =
    active && tool.status === "preparing"
      ? `${t("正在生成工具参数")} · ${category}`
      : active && tool.status === "running"
        ? t(kind.running)
        : active && tool.status === "pending"
          ? `${t("等待执行")} · ${category}`
          : tool.status === "completed" && tool.isError === false
            ? t(kind.completed)
            : tool.status === "completed" && tool.isError === true
              ? kind.failed
                ? t(kind.failed)
                : t("{category}失败", { category })
              : tool.status === "completed"
                ? `${t("已结束")} · ${category}`
                : `${t("结果未记录")} · ${category}`;
  const scope = toolScope(tool);
  return {
    label,
    target: toolTarget(tool, kind.targetKey),
    ...(scope ? { scope } : {}),
    category,
    icon: kind.icon,
  };
}

/** Summarizes distinct operations and active calls while counting invocation IDs once. */
export function presentToolGroup(
  tools: readonly SessionToolView[],
  active: boolean,
): { label: string; count: string; running: number } {
  const unique = [...new Map(tools.map((tool) => [tool.key, tool])).values()];
  const running = active ? unique.filter((tool) => tool.status === "running") : [];
  // 分组标题合并脚本子调用的类别；调用计数仍只统计顶层调用。
  const categories = [
    ...new Set(
      unique.flatMap((tool) => [
        presentTool(tool, active).category,
        ...(tool.children ?? []).map((child) => presentTool(child, false).category),
      ]),
    ),
  ];
  const separator = listSeparator();
  const current =
    running.at(-1) ??
    (active
      ? unique.findLast((tool) => tool.status === "preparing" || tool.status === "pending")
      : undefined);
  const label = current
    ? running.length > 1
      ? t("{count} 项操作正在执行", { count: running.length })
      : [presentTool(current, true).label, presentTool(current, true).target]
          .filter(Boolean)
          .join(" ")
    : categories.join(separator);
  return { label, count: t("{count} 次调用", { count: unique.length }), running: running.length };
}
