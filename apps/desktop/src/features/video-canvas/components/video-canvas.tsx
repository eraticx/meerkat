import type { CanvasAction } from "@meerkat/protocol";
import { useCallback, useRef, useState } from "react";
import {
  ChevronRight,
  CircleAlert,
  Clapperboard,
  History,
  ImagePlus,
  LoaderCircle,
  Save,
  X,
} from "lucide-react";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ImagePreviewDialog } from "@/features/image-generation/components/image-preview-dialog";
import { useCanvasDocument } from "../hooks/use-canvas-document";
import { useCanvasExecution } from "../hooks/use-canvas-execution";
import { useCanvasImages } from "../hooks/use-canvas-images";
import {
  addCanvasReference,
  canvasId,
  deleteCanvasNodes,
  duplicateCanvasNodes,
  newImageNode,
  newVideoNode,
  removeCanvasReferences,
} from "../state/draft";
import { CanvasSurface } from "./canvas-surface";
import { CanvasToolbar } from "./canvas-toolbar";
import { CanvasExecutionSummaryBar } from "./execution-status";
import { CanvasNodeComposer } from "./node-composer";
import { CanvasNodePanel } from "./node-panel";
import { CanvasProjectAssets } from "./project-assets";
import { CanvasProjectSidebar, type CanvasProjectSection } from "./project-sidebar";
import { CanvasVideoComposer } from "./video-composer";
import { CANVAS_VIDEO_CARD_SIZE } from "../state/image-layout";

/** 视频项目画布。生成由用户显式提交，React Flow 仅保存交互投影。 */
export function VideoCanvas({
  projectId,
  title,
}: {
  readonly projectId: string;
  readonly title: string;
}) {
  const document = useCanvasDocument(projectId);
  const images = useCanvasImages(document);
  const canvasRef = useRef<HTMLElement | null>(null);
  const [section, setSection] = useState<CanvasProjectSection>("canvas");
  const [panel, setPanel] = useState<"settings" | "history" | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [selectedEdges, setSelectedEdges] = useState<string[]>([]);
  const [editorNodeId, setEditorNodeId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ nodeId: string; requestId: number } | null>(
    null,
  );
  const [image, setImage] = useState<{ src: string; alt: string } | null>(null);
  const selectedNodes = selected.filter((id) =>
    document.draft.nodes.some(
      (node) => node.nodeId === id && (node.nodeType === "image" || node.nodeType === "video"),
    ),
  );
  const nodeId =
    selected.length === 1 && selectedEdges.length === 0 ? (selectedNodes[0] ?? null) : null;
  const node = document.draft.nodes.find((item) => item.nodeId === nodeId);
  // 单选失效时收起编辑区，再次拖动选中同一节点时仍需显式打开。
  if (editorNodeId !== null && editorNodeId !== nodeId) setEditorNodeId(null);
  const execution = useCanvasExecution(projectId, document, nodeId);
  const preview = useCallback((src: string, alt: string) => setImage({ src, alt }), []);
  const openHistory = (
    action: CanvasAction = node?.nodeType === "video" ? "generate-video" : "generate-image",
  ) => {
    execution.setAction(action);
    execution.setAllNodes(false);
    setPanel("history");
  };
  /** 选中并打开新建节点或执行来源的编辑区。focus 控制是否移动视口。 */
  const selectNode = (nodeId: string, focus = true) => {
    setSection("canvas");
    setPanel(null);
    setSelected([nodeId]);
    setSelectedEdges([]);
    setEditorNodeId(nodeId);
    if (focus)
      setFocusRequest((previous) => ({ nodeId, requestId: (previous?.requestId ?? 0) + 1 }));
  };

  const assertEditable = (ids: ReadonlySet<string>) => {
    const locked =
      document.workflow?.lockedNodeIds.some((id) => ids.has(id)) ||
      document.draft.references.some(
        (reference) =>
          document.workflow?.lockedReferenceIds.includes(reference.id) &&
          (ids.has(reference.targetNodeId) ||
            (reference.source.kind === "node-output" && ids.has(reference.source.nodeId))),
      );
    if (locked) {
      document.report(new Error("所选节点或相关引用正被执行使用，请等待结束后编辑。"));
      return false;
    }
    return true;
  };
  /**
   * 创建媒体节点并更新草稿和布局，默认放在当前视口中央。
   * @param type 新建节点的媒体类型。
   * @param point 右键菜单指定的新节点左上角画布坐标，传入时保持当前视口。
   */
  const create = (type: "image" | "video", point?: { readonly x: number; readonly y: number }) => {
    const pane = canvasRef.current;
    if (!pane) return;
    const index = document.draft.nodes.length + 1;
    const next = type === "video" ? newVideoNode(`视频 ${index}`) : newImageNode(`图片 ${index}`);
    const size = type === "video" ? CANVAS_VIDEO_CARD_SIZE : { width: 256, height: 256 };
    const viewport = document.layout?.viewport ?? { x: 0, y: 0, zoom: 1 };
    const changed = document.change((definition) => ({
      ...definition,
      nodes: [...definition.nodes, next],
    }));
    if (!changed) return;
    document.changeLayout((layout) => ({
      ...layout,
      positions: {
        ...layout.positions,
        [next.nodeId]: point
          ? { x: point.x, y: point.y }
          : {
              x: (pane.clientWidth / 2 - viewport.x) / viewport.zoom - size.width / 2,
              y: (pane.clientHeight / 2 - viewport.y) / viewport.zoom - size.height / 2,
            },
      },
    }));
    selectNode(next.nodeId, !point);
  };
  const remove = () => {
    const ids = new Set(selectedNodes);
    if (!ids.size || !assertEditable(ids)) return;
    const affected = document.draft.references.filter(
      (reference) =>
        reference.source.kind === "node-output" &&
        ids.has(reference.source.nodeId) &&
        !ids.has(reference.targetNodeId),
    ).length;
    if (!document.change((definition) => deleteCanvasNodes(definition, ids))) return;
    document.changeLayout((layout) => ({
      ...layout,
      positions: Object.fromEntries(
        Object.entries(layout.positions).filter(([id]) => !ids.has(id)),
      ),
    }));
    setSelected([]);
    if (affected)
      document.report(
        new Error(`已同步移除 ${affected} 项下游引用及其提示词标签，请检查下游输入。`),
      );
  };
  const copy = async () => {
    const ids = new Set(selectedNodes);
    if (!ids.size) return;
    try {
      const saved = await document.flush();
      const copied = duplicateCanvasNodes(saved.definition, ids, {
        ...saved.currentImages,
        ...saved.currentVideos,
      });
      if (!document.change(() => copied.definition)) return;
      document.changeLayout((layout) => {
        const positions = { ...layout.positions };
        [...ids].forEach((id, index) => {
          const nextId = copied.nodeIds[index];
          const old = images.position(id);
          if (nextId) positions[nextId] = { x: old.x + 48, y: old.y + 48 };
        });
        return { ...layout, positions };
      });
      setSelected(copied.nodeIds);
      setEditorNodeId(copied.nodeIds.length === 1 ? (copied.nodeIds[0] ?? null) : null);
    } catch (cause) {
      document.report(cause);
    }
  };
  const group = () => {
    if (!selectedNodes.length) return;
    const positions = selectedNodes.map((id) => ({ ...images.position(id), ...images.size(id) }));
    const x = Math.min(...positions.map((item) => item.x)) - 24;
    const y = Math.min(...positions.map((item) => item.y)) - 64;
    const id = canvasId();
    document.changeLayout((layout) => ({
      ...layout,
      groups: [
        ...layout.groups,
        {
          id,
          title: "节点分组",
          x,
          y,
          width: Math.max(...positions.map((item) => item.x + item.width)) - x + 24,
          height: Math.max(...positions.map((item) => item.y + item.height)) - y + 24,
        },
      ],
      positions: {
        ...layout.positions,
        ...Object.fromEntries(
          selectedNodes.map((nodeId) => [nodeId, { ...images.position(nodeId), groupId: id }]),
        ),
      },
    }));
    setSelected([id]);
  };
  const ungroup = () =>
    document.changeLayout((layout) => {
      const groups = new Set(
        selected.flatMap((id) =>
          layout.groups.some((item) => item.id === id)
            ? [id]
            : layout.positions[id]?.groupId
              ? [layout.positions[id].groupId]
              : [],
        ),
      );
      return {
        ...layout,
        groups: layout.groups.filter((item) => !groups.has(item.id)),
        positions: Object.fromEntries(
          Object.entries(layout.positions).map(([id, value]) => [
            id,
            value.groupId && groups.has(value.groupId) ? { x: value.x, y: value.y } : value,
          ]),
        ),
      };
    });

  const summary = document.workflow?.summary;
  const composer = {
    document,
    execution,
    settingsOpen: panel === "settings",
    historyOpen: panel === "history",
    onSettings: () => setPanel(panel === "settings" ? null : "settings"),
    onHistory: () => (panel === "history" ? setPanel(null) : openHistory()),
  };
  const mediaNode = node?.nodeType === "image" || node?.nodeType === "video" ? node : null;
  return (
    <div className="flex h-full min-h-0 min-w-[800px] flex-col overflow-hidden bg-background text-foreground">
      <header
        className="video-canvas-titlebar flex h-12 shrink-0 items-center gap-3 border-b bg-sidebar px-4"
        data-tauri-drag-region
      >
        <Clapperboard className="size-4 shrink-0 text-muted-foreground" />
        <h1 className="max-w-48 truncate text-sm font-semibold" title={title}>
          {title}
        </h1>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
        <span className="text-sm text-muted-foreground">
          {section === "canvas" ? "画布 1" : "资产"}
        </span>
        <span role="status" className="ml-auto text-xs text-muted-foreground">
          {!document.workflow
            ? document.error
              ? "尚未载入"
              : "正在载入…"
            : document.saving
              ? "保存中…"
              : document.dirty || document.layoutDirty
                ? "草稿已在本地保护，等待保存"
                : "已保存"}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={!document.workflow || document.conflict}
          onClick={() => {
            void document.flush().then(document.flushLayout).catch(document.report);
          }}
        >
          <Save />
          保存
        </Button>
      </header>
      <div className="flex min-h-0 flex-1">
        <CanvasProjectSidebar section={section} onSectionChange={setSection} />
        <div className="flex min-w-0 flex-1 flex-col">
          {document.conflict ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-warning/25 bg-warning/10 px-4 py-2 text-xs">
              <span>版本冲突，自动保存已暂停。本地草稿已保留。</span>
              <Button
                size="sm"
                variant="outline"
                disabled={!document.dirty && !document.layoutDirty}
                onClick={() => {
                  void document.resolveConflict(true).catch(document.report);
                }}
              >
                以本地草稿更新
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void document.resolveConflict(false).catch(document.report);
                }}
              >
                放弃本地并载入服务端
              </Button>
            </div>
          ) : null}
          {execution.pending ? (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 border-b border-warning/25 bg-warning/10 px-4 py-2 text-xs"
            >
              <span>尚未确认后台是否接收本次提交。查询只读取执行记录。</span>
              <Button
                size="sm"
                variant="outline"
                disabled={execution.busy}
                onClick={() => void execution.queryPending()}
              >
                查询原执行
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={execution.busy}
                onClick={() => void execution.resend()}
              >
                重发本次提交
              </Button>
            </div>
          ) : null}
          {execution.storageBlocked ? (
            <p role="alert" className="border-b px-4 py-2 text-xs text-destructive">
              本地提交身份不可读，已阻止新调用。请保留本地数据并修复存储。
            </p>
          ) : null}
          {summary ? (
            <CanvasExecutionSummaryBar
              summary={summary}
              onOpen={() => {
                selectNode(summary.nodeId);
                openHistory(summary.action);
              }}
            />
          ) : null}
          <div className="relative flex min-h-0 flex-1">
            {/* 提示悬浮在内容区，避免改变画布的测量尺寸。 */}
            {document.error ? (
              <div className="pointer-events-none absolute inset-x-16 top-4 z-20 flex justify-center">
                <Alert
                  variant="destructive"
                  className="pointer-events-auto w-fit min-w-0 max-w-lg shadow-md"
                >
                  <CircleAlert aria-hidden="true" />
                  <AlertDescription className="max-h-32 overflow-y-auto overscroll-contain wrap-anywhere whitespace-pre-wrap">
                    {document.error}
                  </AlertDescription>
                  <AlertAction>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label="关闭提示"
                      onClick={document.clearError}
                    >
                      <X />
                    </Button>
                  </AlertAction>
                </Alert>
              </div>
            ) : null}
            {/* 隐藏画布时保留实例和尺寸，切回后继续使用原视口与选中状态。 */}
            <main
              ref={canvasRef}
              aria-label="项目画布"
              aria-hidden={section !== "canvas"}
              inert={section !== "canvas"}
              className={`relative min-w-0 flex-1 ${section !== "canvas" ? "pointer-events-none opacity-0" : ""}`}
            >
              {document.workflow && document.layout ? (
                <CanvasSurface
                  projectId={projectId}
                  document={document}
                  images={images}
                  selected={selected}
                  selectedEdges={selectedEdges}
                  focusRequest={focusRequest}
                  editor={
                    mediaNode && mediaNode.nodeId === editorNodeId
                      ? {
                          nodeId: mediaNode.nodeId,
                          content:
                            mediaNode.nodeType === "video" ? (
                              <CanvasVideoComposer
                                key={mediaNode.nodeId}
                                node={mediaNode}
                                {...composer}
                              />
                            ) : (
                              <CanvasNodeComposer
                                key={mediaNode.nodeId}
                                projectId={projectId}
                                node={mediaNode}
                                {...composer}
                              />
                            ),
                        }
                      : null
                  }
                  onSelection={setSelected}
                  onEdgeSelection={setSelectedEdges}
                  onOpenEditor={setEditorNodeId}
                  onPreview={preview}
                  onCreateAt={create}
                  onConnect={(source, target) => {
                    if (document.workflow?.lockedNodeIds.includes(target)) {
                      document.report(new Error("目标节点正被执行使用，暂不能更改输入。"));
                      return;
                    }
                    document.change((definition) =>
                      addCanvasReference(definition, target, {
                        kind: "node-output",
                        nodeId: source,
                      }),
                    );
                  }}
                />
              ) : (
                <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
                  {document.error ? (
                    "画布未能加载，请处理错误后重新进入。"
                  ) : (
                    <>
                      <LoaderCircle className="size-4 animate-spin" />
                      正在读取画布…
                    </>
                  )}
                </div>
              )}
              <CanvasToolbar
                ready={Boolean(document.workflow && document.layout)}
                busy={execution.busy}
                nodeCount={selectedNodes.length}
                selectedCount={selected.length}
                onCreateImage={() => create("image")}
                onCreateVideo={() => create("video")}
                onCopy={() => void copy()}
                onDelete={remove}
                onGroup={group}
                onUngroup={ungroup}
              />
              {panel === null ? (
                <Button
                  size="icon"
                  variant="outline"
                  className="absolute top-4 right-4 z-10 bg-card/95 shadow-sm"
                  aria-label={nodeId ? "查看节点历史与候选" : "查看项目历史与候选"}
                  title={nodeId ? "节点历史与候选" : "项目历史与候选"}
                  disabled={!document.workflow}
                  onClick={() => openHistory()}
                >
                  <History />
                </Button>
              ) : null}
              {document.workflow && document.draft.nodes.length === 0 ? (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="max-w-xs space-y-2 text-center text-muted-foreground">
                    <ImagePlus className="mx-auto mb-4 size-8 opacity-50" />
                    <p className="text-sm">从左侧工具栏添加图片或视频节点</p>
                  </div>
                </div>
              ) : null}
              {selectedEdges.length ? (
                <Button
                  className="absolute bottom-3 left-16 z-10"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const ids = new Set(selectedEdges);
                    if (document.workflow?.lockedReferenceIds.some((id) => ids.has(id))) {
                      document.report(new Error("所选引用正在被执行使用。"));
                      return;
                    }
                    document.change((definition) => removeCanvasReferences(definition, ids));
                    setSelectedEdges([]);
                  }}
                >
                  删除选中连线与引用
                </Button>
              ) : null}
              {panel ? (
                <CanvasNodePanel
                  view={panel}
                  projectId={projectId}
                  node={mediaNode}
                  document={document}
                  execution={execution}
                  onViewChange={setPanel}
                  onPreview={preview}
                />
              ) : null}
            </main>
            {section === "assets" ? (
              <div className="absolute inset-0 flex bg-background">
                <CanvasProjectAssets projectId={projectId} onPreview={preview} />
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <ImagePreviewDialog image={image} onClose={() => setImage(null)} />
    </div>
  );
}
