import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { PanelRightClose, Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t, useTranslation } from "@/lib/i18n";
import { rightWorkspacePages } from "./registry";
import type { RightWorkspaceContext } from "./types";
import type { RightWorkspaceController } from "./use-right-workspace";

/** Common Tab chrome; registered pages own all feature-specific rendering and data queries. */
export function RightWorkspace({
  controller,
  context,
  width,
}: {
  readonly controller: RightWorkspaceController;
  readonly context: RightWorkspaceContext;
  readonly width: number;
}) {
  useTranslation();
  const tabList = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const { tabs, activeId, visible } = controller;
  const close = (id: string) => {
    if (controller.closeTab(id)) restoreFocus.current = true;
  };
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    const target = visible
      ? tabList.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
      : document.getElementById("right-workspace-toggle");
    target?.focus();
  }, [tabs, activeId, visible]);
  useEffect(() => {
    if (visible)
      tabList.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [visible, activeId]);
  const navigateTabs = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "tab")
      return;
    const index = tabs.findIndex((tab) => tab.id === activeId);
    let next: number;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else if (event.key === "Delete") {
      event.preventDefault();
      if (activeId) close(activeId);
      return;
    } else return;
    event.preventDefault();
    const tab = tabs[next];
    if (tab) {
      controller.activateTab(tab.id);
      tabList.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
    }
  };
  return (
    <aside
      aria-label={t("右侧工作区")}
      hidden={!visible}
      inert={!visible}
      className={`${visible ? "flex" : "hidden"} min-h-0 shrink-0 flex-col border-l bg-background shadow-xl`}
      style={{ width }}
    >
      <div className="flex h-11 shrink-0 items-center border-b">
        <div
          ref={tabList}
          role="tablist"
          aria-label={t("功能标签页")}
          onKeyDown={navigateTabs}
          className="flex min-w-0 flex-1 self-stretch overflow-x-auto"
        >
          {tabs.map((tab) => {
            const definition = rightWorkspacePages[tab.request.kind];
            const Icon = definition.icon;
            const title = tab.title ?? t(definition.label);
            const selected = tab.id === activeId;
            return (
              <div
                key={tab.id}
                role="presentation"
                className={`flex shrink-0 items-center border-r ${selected ? "bg-muted/70" : "text-muted-foreground"}`}
              >
                <button
                  type="button"
                  role="tab"
                  id={`right-tab-${tab.id}`}
                  aria-controls={`right-page-${tab.id}`}
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  title={title}
                  onClick={() => controller.activateTab(tab.id)}
                  className="flex h-full max-w-44 items-center gap-1.5 px-2 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="truncate">{title}</span>
                </button>
                <button
                  type="button"
                  aria-label={t("关闭标签页：{title}", { title })}
                  title={t("关闭标签页")}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => close(tab.id)}
                  className="mr-1 rounded p-0.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <X className="size-3" />
                </button>
              </div>
            );
          })}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("新建标签页")}
          aria-label={t("新建标签页")}
          onClick={() => controller.openTab({ kind: "new" })}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          title={t("收起右侧栏")}
          aria-label={t("收起右侧栏")}
          onClick={controller.hide}
        >
          <PanelRightClose />
        </Button>
      </div>
      {tabs.map((tab) => {
        const definition = rightWorkspacePages[tab.request.kind];
        const active = visible && tab.id === activeId;
        return (
          <div
            key={`${tab.id}:${definition.contextKey?.(context) ?? ""}`}
            role="tabpanel"
            id={`right-page-${tab.id}`}
            aria-labelledby={`right-tab-${tab.id}`}
            hidden={!active}
            inert={!active}
            className={`${active ? "flex" : "hidden"} min-h-0 flex-1 flex-col`}
          >
            {definition.render({
              tab,
              context,
              active,
              definitions: Object.values(rightWorkspacePages),
              openTab: controller.openTab,
              onClose: () => controller.closeTab(tab.id),
              onComplete: () => controller.completeTab(tab.id),
              registerCloseGuard: (guard) => controller.registerCloseGuard(tab.id, guard),
              setTitle: (title) => controller.setTitle(tab.id, title),
            })}
          </div>
        );
      })}
    </aside>
  );
}
