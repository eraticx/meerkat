import { useState } from "react";
import {
  ArrowLeft,
  Archive,
  Bot,
  BrainCircuit,
  Cable,
  Info,
  Languages,
  Search,
  ServerCog,
  ShieldCheck,
  UserRoundCog,
} from "lucide-react";
import { Link, NavLink } from "react-router";

import { ScrollArea } from "@/components/ui/scroll-area";
import { t, useLocaleStore } from "@/lib/i18n";

/**
 * 渲染设置路由专用的左侧导航。
 *
 * @returns 包含应用返回入口、搜索框和设置菜单的侧栏节点。
 */
export function SettingsSidebar() {
  useLocaleStore((state) => state.locale);
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLowerCase();
  const matches = (...terms: string[]) =>
    normalizedQuery === "" || terms.some((term) => term.toLowerCase().includes(normalizedQuery));
  const showsProviderSetting = matches(t("提供商管理"), "provider");
  const showsModelSettings = matches(
    t("模型设置"),
    "默认 模型 快速 标题 提交信息 长会话 自动 压缩 上下文 百分比",
    "model settings default model quick model title commit message long session compaction context percentage",
  );
  const showsAgentSetting = matches(
    t("智能体"),
    "agent",
    "名字 描述 提示词",
    "name description prompt",
  );
  const showsPersonalizationSetting = matches(
    t("个性化"),
    "personalization",
    "自定义 系统提示词 agents.md",
    "custom prompt",
  );
  const showsMcpSetting = matches(t("MCP 服务"), "mcp server");
  const showsPermissionSetting = matches(
    t("权限"),
    "permission",
    "命令 始终允许",
    "command always allow",
  );
  const showsLanguageSetting = matches(t("语言"), "language", "中文 english");
  const showsArchiveSetting = matches(t("已归档会话"), "archive", "归档项目 对话");
  const showsAboutSetting = matches(
    t("关于"),
    "about",
    "应用 版本 软件更新 检查更新",
    "version update",
  );

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar">
      <div className="titlebar-header flex h-14 shrink-0 items-center px-2" data-tauri-drag-region>
        <Link
          to="/"
          className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm font-medium text-sidebar-foreground/75 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
        >
          <ArrowLeft className="size-4 shrink-0" />
          <span>{t("返回应用")}</span>
        </Link>
      </div>

      <div className="p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={query}
            aria-label={t("搜索设置")}
            placeholder={t("搜索设置...")}
            className="h-9 w-full rounded-md border bg-background pr-3 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>

      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{ role: "navigation", "aria-label": t("设置菜单") }}
        contentClassName="px-2 pb-3"
      >
        {showsProviderSetting ? (
          <NavLink
            to="/settings"
            end
            className={({ isActive }) =>
              `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
                isActive
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
              }`
            }
          >
            <ServerCog className="size-4 shrink-0" />
            <span>{t("提供商管理")}</span>
          </NavLink>
        ) : null}
        {showsModelSettings ? (
          <NavLink
            to="/settings/models"
            className={({ isActive }) =>
              `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
                isActive
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
              }`
            }
          >
            <BrainCircuit className="size-4 shrink-0" />
            <span>{t("模型设置")}</span>
          </NavLink>
        ) : null}
        {showsAgentSetting ? (
          <NavLink
            to="/settings/agents"
            className={({ isActive }) =>
              `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
                isActive
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
              }`
            }
          >
            <Bot className="size-4 shrink-0" />
            <span>{t("智能体")}</span>
          </NavLink>
        ) : null}
        {showsPersonalizationSetting ? (
          <NavLink
            to="/settings/personalization"
            className={({ isActive }) =>
              `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
                isActive
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
              }`
            }
          >
            <UserRoundCog className="size-4 shrink-0" />
            <span>{t("个性化")}</span>
          </NavLink>
        ) : null}
        {showsMcpSetting ? (
          <NavLink
            to="/settings/mcp"
            className={({ isActive }) =>
              `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
                isActive
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
              }`
            }
          >
            <Cable className="size-4 shrink-0" />
            <span>{t("MCP 服务")}</span>
          </NavLink>
        ) : null}
        {showsPermissionSetting ? (
          <NavLink
            to="/settings/permissions"
            className={({ isActive }) =>
              `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
                isActive
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
              }`
            }
          >
            <ShieldCheck className="size-4 shrink-0" />
            <span>{t("权限")}</span>
          </NavLink>
        ) : null}
        {showsLanguageSetting ? (
          <NavLink
            to="/settings/language"
            className={({ isActive }) =>
              `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
                isActive
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
              }`
            }
          >
            <Languages className="size-4 shrink-0" />
            <span>{t("语言")}</span>
          </NavLink>
        ) : null}
        {showsArchiveSetting ? (
          <NavLink
            to="/settings/archived"
            className={({ isActive }) =>
              `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
                isActive
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
              }`
            }
          >
            <Archive className="size-4 shrink-0" />
            <span>{t("已归档会话")}</span>
          </NavLink>
        ) : null}
        {showsAboutSetting ? (
          <NavLink
            to="/settings/about"
            className={({ isActive }) =>
              `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
                isActive
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
              }`
            }
          >
            <Info className="size-4 shrink-0" />
            <span>{t("关于")}</span>
          </NavLink>
        ) : null}
        {!showsProviderSetting &&
        !showsModelSettings &&
        !showsAgentSetting &&
        !showsPersonalizationSetting &&
        !showsMcpSetting &&
        !showsPermissionSetting &&
        !showsLanguageSetting &&
        !showsArchiveSetting &&
        !showsAboutSetting ? (
          <p className="px-2.5 py-2 text-sm text-muted-foreground">{t("无匹配设置")}</p>
        ) : null}
      </ScrollArea>
    </aside>
  );
}
