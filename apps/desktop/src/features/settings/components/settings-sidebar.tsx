import {
  ArrowLeft,
  Archive,
  Bot,
  BrainCircuit,
  Cable,
  Info,
  Languages,
  Palette,
  ServerCog,
  ShieldCheck,
  UserRoundCog,
} from "lucide-react";
import { Link, NavLink } from "react-router";

import { ScrollArea } from "@/components/ui/scroll-area";
import { t, useLocaleStore } from "@/lib/i18n";

const navLinkClassName = ({ isActive }: { isActive: boolean }) =>
  `flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-sm transition-colors ${
    isActive
      ? "bg-sidebar-selected font-medium text-sidebar-selected-foreground"
      : "text-sidebar-foreground/75 hover:bg-sidebar-accent/70 hover:text-sidebar-foreground"
  }`;

/**
 * 渲染设置路由专用的左侧导航。
 *
 * @returns 包含应用返回入口和设置菜单的侧栏节点。
 */
export function SettingsSidebar() {
  useLocaleStore((state) => state.locale);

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

      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{ role: "navigation", "aria-label": t("设置菜单") }}
        contentClassName="px-2 pt-3 pb-3"
      >
        <NavLink to="/settings" end className={navLinkClassName}>
          <ServerCog className="size-4 shrink-0" />
          <span>{t("提供商管理")}</span>
        </NavLink>
        <NavLink to="/settings/models" className={navLinkClassName}>
          <BrainCircuit className="size-4 shrink-0" />
          <span>{t("模型设置")}</span>
        </NavLink>
        <NavLink to="/settings/agents" className={navLinkClassName}>
          <Bot className="size-4 shrink-0" />
          <span>{t("智能体")}</span>
        </NavLink>
        <NavLink to="/settings/personalization" className={navLinkClassName}>
          <UserRoundCog className="size-4 shrink-0" />
          <span>{t("个性化")}</span>
        </NavLink>
        <NavLink to="/settings/mcp" className={navLinkClassName}>
          <Cable className="size-4 shrink-0" />
          <span>{t("MCP 服务")}</span>
        </NavLink>
        <NavLink to="/settings/permissions" className={navLinkClassName}>
          <ShieldCheck className="size-4 shrink-0" />
          <span>{t("权限")}</span>
        </NavLink>
        <NavLink to="/settings/appearance" className={navLinkClassName}>
          <Palette className="size-4 shrink-0" />
          <span>{t("外观")}</span>
        </NavLink>
        <NavLink to="/settings/language" className={navLinkClassName}>
          <Languages className="size-4 shrink-0" />
          <span>{t("语言")}</span>
        </NavLink>
        <NavLink to="/settings/archived" className={navLinkClassName}>
          <Archive className="size-4 shrink-0" />
          <span>{t("已归档会话")}</span>
        </NavLink>
        <NavLink to="/settings/about" className={navLinkClassName}>
          <Info className="size-4 shrink-0" />
          <span>{t("关于")}</span>
        </NavLink>
      </ScrollArea>
    </aside>
  );
}
