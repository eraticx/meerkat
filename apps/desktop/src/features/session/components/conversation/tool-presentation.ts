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
  icon: ToolIcon;
};

function listSeparator(): string {
  return useLocaleStore.getState().locale === "en" ? ", " : "、";
}

/**
 * 根据单条调用的真实状态生成工具行文案。
 * @param tool 调用名称、参数及结果状态。
 * @param active 所属轮次是否仍在执行。
 * @returns 本地化状态、参数摘要及对应图标。
 */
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
    return { label, target: tool.toolName, icon: "tool" };
  }
  const category = t(kind.category);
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
    icon: kind.icon,
  };
}

/**
 * 汇总工具组的调用次数、展开列表中的操作类别和当前进度。
 * @param tools 原始顶层调用，按身份去重统计总次数。
 * @param visibleTools 列表中的同级调用，按呈现顺序统计类别频次。
 * @param active 当前分组是否仍在执行。
 * @returns 本地化的摘要标题与顶层调用总次数。
 */
export function presentToolGroup(
  tools: readonly SessionToolView[],
  visibleTools: readonly SessionToolView[],
  active: boolean,
): { label: string; count: string } {
  const unique = [...new Map(tools.map((tool) => [tool.key, tool])).values()];
  const running = active ? unique.filter((tool) => tool.status === "running") : [];
  const root =
    running.at(-1) ??
    (active
      ? unique.findLast((tool) => tool.status === "preparing" || tool.status === "pending")
      : undefined);

  let label: string;
  if (running.length > 1) {
    label = t("{count} 项操作正在执行", { count: running.length });
  } else if (root) {
    let current: SessionToolView = root;
    while (current.toolName.toLowerCase() === "codemode" && current.status !== "preparing") {
      const child = current.children?.findLast((tool) => tool.status === "running");
      if (!child) break;
      current = child;
    }
    const presentation = presentTool(current, true);
    label = [presentation.label, presentation.target].filter(Boolean).join(" ");
  } else {
    const counts = new Map<string, number>();
    for (const tool of visibleTools) {
      const category = t(TOOL_KINDS[tool.toolName.toLowerCase()]?.category ?? "工具调用");
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    label = [...counts]
      .map(([category, count]) => (count > 1 ? `${category} ×${count}` : category))
      .join(listSeparator());
  }
  return { label, count: t("{count} 次调用", { count: unique.length }) };
}
