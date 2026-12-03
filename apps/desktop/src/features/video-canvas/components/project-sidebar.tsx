import { ArrowLeft, Images, PanelsTopLeft } from "lucide-react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 项目菜单只切换工作区，不持有画布节点或资产内容。 */
export type CanvasProjectSection = "canvas" | "assets";

const projectSections = [
  { id: "canvas", title: "画布", icon: PanelsTopLeft },
  { id: "assets", title: "资产", icon: Images },
] as const;

/** 渲染项目纵向菜单，将所选区域交给右侧工作区展示。 */
export function CanvasProjectSidebar({
  section,
  onSectionChange,
}: {
  readonly section: CanvasProjectSection;
  readonly onSectionChange: (section: CanvasProjectSection) => void;
}) {
  return (
    <aside
      aria-label="项目导航"
      className="flex w-40 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground xl:w-44"
    >
      <nav aria-label="项目菜单" className="flex-1 space-y-1 p-3">
        {projectSections.map(({ id, title, icon: Icon }) => (
          <Button
            key={id}
            variant="ghost"
            aria-pressed={section === id}
            className={cn(
              "h-10 w-full justify-start gap-3 px-3 text-sidebar-foreground/75 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              section === id && "bg-sidebar-accent font-semibold text-sidebar-accent-foreground",
            )}
            onClick={() => onSectionChange(id)}
          >
            <Icon className="size-4" />
            {title}
          </Button>
        ))}
      </nav>

      <div className="shrink-0 border-t border-sidebar-border p-3">
        <Link
          to="/"
          className="flex h-9 items-center gap-2 rounded-md px-2.5 text-xs text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <ArrowLeft className="size-3.5" />
          返回工作台
        </Link>
      </div>
    </aside>
  );
}
