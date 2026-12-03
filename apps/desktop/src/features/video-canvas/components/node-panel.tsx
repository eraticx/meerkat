import type { CanvasImageNode, CanvasVideoNode } from "@meerkat/protocol";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import type { CanvasExecutionView } from "../hooks/use-canvas-execution";
import { CanvasHistoryPanel } from "./history-panel";
import { CanvasNodeEditor } from "./node-editor";
import { CanvasVideoNodeEditor } from "./video-node-editor";

/** 次级面板只由明确入口打开；切换视图或关闭不会更改节点选择与草稿。 */
export function CanvasNodePanel({
  view,
  projectId,
  node,
  document,
  execution,
  onViewChange,
  onPreview,
}: {
  readonly view: "settings" | "history";
  readonly projectId: string;
  readonly node: CanvasImageNode | CanvasVideoNode | null;
  readonly document: CanvasDocument;
  readonly execution: CanvasExecutionView;
  readonly onViewChange: (view: "settings" | "history" | null) => void;
  readonly onPreview: (src: string, alt: string) => void;
}) {
  return (
    <aside
      aria-label={view === "settings" ? "节点更多设置" : "历史与候选"}
      className="absolute top-4 right-4 bottom-4 z-10 w-80 space-y-4 overflow-y-auto rounded-xl border bg-card/95 p-4 shadow-lg backdrop-blur-sm xl:w-[360px] 2xl:w-[390px]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {view === "settings" ? "更多设置" : "历史与候选"}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="关闭次级面板"
          title="关闭次级面板"
          onClick={() => onViewChange(null)}
        >
          <X />
        </Button>
      </div>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant={view === "settings" ? "secondary" : "ghost"}
          disabled={!node}
          onClick={() => onViewChange("settings")}
        >
          更多设置
        </Button>
        <Button
          size="sm"
          variant={view === "history" ? "secondary" : "ghost"}
          onClick={() => onViewChange("history")}
        >
          历史与候选
        </Button>
      </div>
      {view === "settings" && node?.nodeType === "video" ? (
        <CanvasVideoNodeEditor
          key={node.nodeId}
          projectId={projectId}
          node={node}
          document={document}
          execution={execution}
        />
      ) : view === "settings" && node?.nodeType === "image" ? (
        <CanvasNodeEditor
          key={node.nodeId}
          projectId={projectId}
          node={node}
          document={document}
          execution={execution}
        />
      ) : view === "settings" ? (
        <p className="text-xs text-muted-foreground">请选择单个节点查看设置。</p>
      ) : null}
      {view === "history" ? (
        <CanvasHistoryPanel
          projectId={projectId}
          nodeId={node?.nodeId ?? null}
          document={document}
          execution={execution}
          onPreview={onPreview}
        />
      ) : null}
    </aside>
  );
}
