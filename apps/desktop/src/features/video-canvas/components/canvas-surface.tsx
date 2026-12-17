import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type Ref,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  Background,
  Controls,
  NodeToolbar,
  PanOnScrollMode,
  Position,
  ReactFlow,
  SelectionMode,
  useStoreApi,
  useViewport,
  type Edge,
  type KeyCode,
  type NodeChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import type { CanvasImages } from "../hooks/use-canvas-images";
import { useCanvasViewportInteraction } from "../hooks/use-canvas-viewport-interaction";
import { CANVAS_VIDEO_CARD_SIZE } from "../state/image-layout";
import { CanvasContextMenu } from "./canvas-context-menu";
import {
  applyCanvasLayoutMovements,
  hasCanvasLayoutMovements,
  projectCanvasFlowEdges,
  projectCanvasFlowNodes,
  type CanvasFlowNode,
  type CanvasNodeMeasuredMap,
} from "./canvas-flow-projection";
import { CanvasGroupCard, CanvasImageCard } from "./image-card";
import { CanvasVideoCard } from "./video-card";
const nodeTypes = {
  "canvas-image": CanvasImageCard,
  "canvas-video": CanvasVideoCard,
  "canvas-group": CanvasGroupCard,
};
const DEFAULT_VIEWPORT = { x: 0, y: 0, zoom: 1 } as const;
const FIT_VIEW_OPTIONS = { padding: 0.2, maxZoom: 1 } as const;
/** 默认仅鼠标中键拖动平移；按住空格时临时切为左键抓手。 */
const PAN_DEFAULT_BUTTONS = [1];
const MULTI_SELECTION_KEYS: KeyCode = ["Shift", "Meta", "Control"];
const ZOOM_ACTIVATION_KEYS: KeyCode = ["Meta", "Control"];

/** 画布视图暴露的只读命令接口；视口仅在前端维护，不参与布局持久化。 */
export interface CanvasSurfaceHandle {
  /** 返回当前可见画布中心的绝对坐标；画布容器尚未就绪时返回 null。 */
  getViewportCenter: () => { readonly x: number; readonly y: number } | null;
}

/**
 * 将视口缩放同步为画布容器 CSS 变量（仅 zoom > 1 时启用反向补偿），
 * 避免节点上方文字随画布放大持续变大，且缩放/平移期间不触发节点 React 重渲染。
 */
function CanvasZoomStyleSync({ paneRef }: { readonly paneRef: RefObject<HTMLDivElement | null> }) {
  const store = useStoreApi();
  useEffect(() => {
    const sync = (zoom: number) => {
      const element = paneRef.current;
      if (!element) return;
      const factor = Math.max(1, zoom);
      element.style.setProperty("--canvas-label-scale", String(1 / factor));
      element.style.setProperty("--canvas-label-width-factor", String(factor));
    };
    let previousZoom = store.getState().transform[2];
    sync(previousZoom);
    return store.subscribe((state) => {
      const zoom = state.transform[2];
      if (zoom === previousZoom) return;
      previousZoom = zoom;
      sync(zoom);
    });
  }, [paneRef, store]);
  return null;
}

/** 编辑区保持固定屏幕宽度，锚定主图或视频节点底部。 */
function CanvasEditorToolbar({
  nodeId,
  content,
  anchorWidth,
  bottomGap,
}: {
  readonly nodeId: string;
  readonly content: ReactNode;
  readonly anchorWidth: number;
  readonly bottomGap: number;
}) {
  const { zoom } = useViewport();
  return (
    <NodeToolbar
      nodeId={nodeId}
      position={Position.Bottom}
      align="start"
      offset={16 + bottomGap * zoom}
      isVisible
    >
      <div className="flex justify-center" style={{ width: anchorWidth * zoom }}>
        <div className="w-[560px] shrink-0 max-w-[calc(100vw-8rem)]">{content}</div>
      </div>
    </NodeToolbar>
  );
}

/** 将业务节点和引用投影到画布库；选择、拖拽、分组坐标及视口不改变执行事实。 */
export function CanvasSurface({
  projectId,
  document,
  images,
  selected,
  selectedEdges,
  focusRequest,
  editor,
  surfaceRef,
  active = true,
  onSelection,
  onEdgeSelection,
  onOpenEditor,
  onConnect,
  onPreview,
  onCreateAt,
}: {
  readonly projectId: string;
  readonly document: CanvasDocument;
  readonly images: CanvasImages;
  readonly selected: string[];
  readonly selectedEdges: string[];
  /** 创建节点或查看执行时定位；普通选择、拖拽和轮询不改变视口。 */
  readonly focusRequest: { readonly nodeId: string; readonly requestId: number } | null;
  /** 用户打开的单节点编辑区，在 React Flow 上下文中锚定。 */
  readonly editor: { readonly nodeId: string; readonly content: ReactNode } | null;
  /** 供父级按需读取当前实时视口，不触发 React 重渲染。 */
  readonly surfaceRef?: Ref<CanvasSurfaceHandle>;
  /** 画布是否处于当前可见标签页，用于隔离全局快捷键与空格抓手。 */
  readonly active?: boolean;
  readonly onSelection: Dispatch<SetStateAction<string[]>>;
  readonly onEdgeSelection: Dispatch<SetStateAction<string[]>>;
  /** 点击或键盘激活节点时打开其编辑区。 */
  readonly onOpenEditor: (nodeId: string) => void;
  readonly onConnect: (source: string, target: string) => void;
  readonly onPreview: (src: string, alt: string) => void;
  /** point 为右键位置的画布绝对坐标。 */
  readonly onCreateAt: (
    type: "image" | "video",
    point: { readonly x: number; readonly y: number },
  ) => void;
}) {
  const paneRef = useRef<HTMLDivElement | null>(null);
  const flow = useRef<ReactFlowInstance<CanvasFlowNode> | null>(null);
  const menuPoint = useRef<{ x: number; y: number } | null>(null);
  // 仅在首次挂载且画布已有节点或分组时自动居中适配，空画布后续新建节点不触发 fitView。
  const [shouldFitInitialView] = useState(
    () =>
      (document.layout?.groups.length ?? 0) > 0 ||
      document.draft.nodes.some((item) => item.nodeType === "image" || item.nodeType === "video"),
  );
  useImperativeHandle(
    surfaceRef,
    () => ({
      getViewportCenter: () => {
        const pane = paneRef.current;
        if (!pane) return null;
        const viewport = flow.current?.getViewport() ?? DEFAULT_VIEWPORT;
        return {
          x: (pane.clientWidth / 2 - viewport.x) / viewport.zoom,
          y: (pane.clientHeight / 2 - viewport.y) / viewport.zoom,
        };
      },
    }),
    [],
  );
  // 保留 React Flow 测量结果和拖拽态，避免受控 nodes 重建时清空 handleBounds 导致连线消失。
  const [measuredById, setMeasuredById] = useState<CanvasNodeMeasuredMap>({});
  const [draggingIds, setDraggingIds] = useState<ReadonlySet<string>>(() => new Set());
  const { spacePanning } = useCanvasViewportInteraction({
    active,
    draggingNode: draggingIds.size > 0,
    flowRef: flow,
  });
  useEffect(() => {
    const validIds = new Set<string>([
      ...(document.layout?.groups.map((group) => group.id) ?? []),
      ...document.draft.nodes
        .filter((item) => item.nodeType === "image" || item.nodeType === "video")
        .map((item) => item.nodeId),
    ]);
    setMeasuredById((old) =>
      Object.keys(old).every((id) => validIds.has(id))
        ? old
        : Object.fromEntries(Object.entries(old).filter(([id]) => validIds.has(id))),
    );
    setDraggingIds((old) =>
      [...old].every((id) => validIds.has(id))
        ? old
        : new Set([...old].filter((id) => validIds.has(id))),
    );
  }, [document.draft.nodes, document.layout?.groups]);
  useEffect(() => {
    if (!focusRequest || !flow.current) return;
    if (!document.draft.nodes.some((node) => node.nodeId === focusRequest.nodeId)) return;
    // 布局使用绝对坐标，因此分组内和视口外的节点也可以直接居中。
    const point = images.position(focusRequest.nodeId);
    const size =
      images.layouts[focusRequest.nodeId]?.primary.size ?? images.size(focusRequest.nodeId);
    const zoom = Math.min(1, Math.max(0.75, flow.current.getZoom()));
    // 仅明确定位时为下方编辑区留出空间，普通选择、输入和轮询不移动视口。
    const editorOffset = editor?.nodeId === focusRequest.nodeId ? 120 / zoom : 0;
    void flow.current.setCenter(
      point.x + size.width / 2,
      point.y + size.height / 2 + editorOffset,
      {
        zoom,
        duration: 200,
      },
    );
  }, [focusRequest]);
  const nodes: CanvasFlowNode[] = useMemo(
    () =>
      projectCanvasFlowNodes({
        projectId,
        document,
        images,
        selected,
        measuredById,
        draggingIds,
        onPreview,
      }),
    [projectId, document, images, selected, measuredById, draggingIds, onPreview],
  );
  const edges: Edge[] = useMemo(
    () =>
      projectCanvasFlowEdges({
        references: document.draft.references,
        selectedEdges,
        lockedReferenceIds: document.workflow?.lockedReferenceIds,
      }),
    [document.draft.references, selectedEdges, document.workflow?.lockedReferenceIds],
  );
  const moveNodes = (changes: NodeChange<CanvasFlowNode>[]) => {
    const dimensionChanges = changes.filter(
      (change): change is Extract<NodeChange<CanvasFlowNode>, { type: "dimensions" }> =>
        change.type === "dimensions" && change.dimensions !== undefined,
    );
    if (dimensionChanges.length) {
      setMeasuredById((old) => {
        let next: Record<string, { readonly width: number; readonly height: number }> | null = null;
        for (const change of dimensionChanges) {
          const measured = change.dimensions;
          if (!measured) continue;
          const current = old[change.id];
          if (current?.width === measured.width && current?.height === measured.height) continue;
          next ??= { ...old };
          next[change.id] = { width: measured.width, height: measured.height };
        }
        return next ?? old;
      });
    }
    const selections = changes.filter((change) => change.type === "select");
    if (selections.length)
      onSelection((old) => {
        const next = new Set(old);
        for (const change of selections) {
          if (change.selected) next.add(change.id);
          else next.delete(change.id);
        }
        return [...next];
      });
    const movements = changes.filter((change) => change.type === "position");
    const dragChanges = movements.filter((change) => typeof change.dragging === "boolean");
    if (dragChanges.length) {
      setDraggingIds((old) => {
        let next: Set<string> | null = null;
        for (const change of dragChanges) {
          const activeDrag = old.has(change.id);
          if (change.dragging && !activeDrag) {
            next ??= new Set(old);
            next.add(change.id);
          } else if (!change.dragging && activeDrag) {
            next ??= new Set(old);
            next.delete(change.id);
          }
        }
        return next ?? old;
      });
    }
    if (!movements.length || !document.layout) return;
    if (!hasCanvasLayoutMovements(document.layout, movements, images.position)) return;
    document.changeLayout((layout) => applyCanvasLayoutMovements(layout, movements));
  };

  const editorLayout = editor ? images.layouts[editor.nodeId] : undefined;
  if (!document.layout) return null;
  return (
    <CanvasContextMenu
      disabled={!document.workflow}
      shouldOpen={(event) => {
        // 仅画布空白处打开；节点、连线、选区、控件及空格抓手状态下不弹出菜单。
        const target = event.target as Element;
        if (spacePanning || !flow.current || !target.classList.contains("react-flow__pane")) {
          return false;
        }
        menuPoint.current = flow.current.screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        });
        return true;
      }}
      onCreateImage={() => {
        if (menuPoint.current) onCreateAt("image", menuPoint.current);
      }}
      onCreateVideo={() => {
        if (menuPoint.current) onCreateAt("video", menuPoint.current);
      }}
    >
      <ReactFlow<CanvasFlowNode>
        ref={paneRef}
        data-space-panning={spacePanning ? "true" : undefined}
        proOptions={{ hideAttribution: true }}
        onMouseDownCapture={(event) => {
          // 空格抓手左键拖拽时 d3-zoom 不阻止 mousedown 默认行为；提前 preventDefault
          // 避免 WebKit 触发原生选区/拖拽光标抖动，并释放可能位于滚动面板内的旧焦点。
          if (
            !spacePanning ||
            event.button !== 0 ||
            !(event.target instanceof Element) ||
            !event.target.closest(".react-flow__pane")
          ) {
            return;
          }
          const ownerDocument = event.currentTarget.ownerDocument;
          if (
            ownerDocument.activeElement instanceof HTMLElement &&
            ownerDocument.activeElement !== ownerDocument.body
          ) {
            ownerDocument.activeElement.blur();
          }
          event.preventDefault();
        }}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={moveNodes}
        onNodeClick={(_, node) => {
          if (node.type === "canvas-image" || node.type === "canvas-video") onOpenEditor(node.id);
        }}
        onKeyDown={(event) => {
          // 空格键用于临时抓手平移画布，仅保留 Enter 键盘激活已聚焦节点的编辑区。
          const target = event.target;
          if (
            event.key === "Enter" &&
            target instanceof HTMLElement &&
            (target.classList.contains("react-flow__node-canvas-image") ||
              target.classList.contains("react-flow__node-canvas-video")) &&
            target.dataset["id"]
          ) {
            onOpenEditor(target.dataset["id"]);
          }
        }}
        onInit={(instance) => {
          flow.current = instance;
        }}
        onEdgesChange={(changes) =>
          onEdgeSelection((old) => {
            const next = new Set(old);
            for (const change of changes)
              if (change.type === "select") {
                if (change.selected) next.add(change.id);
                else next.delete(change.id);
              }
            return [...next];
          })
        }
        onConnect={({ source, target }) => onConnect(source, target)}
        fitView={shouldFitInitialView}
        fitViewOptions={FIT_VIEW_OPTIONS}
        minZoom={0.1}
        maxZoom={4}
        panOnScroll
        panOnScrollMode={PanOnScrollMode.Free}
        panOnScrollSpeed={1}
        zoomOnScroll={false}
        zoomOnPinch
        zoomActivationKeyCode={active ? ZOOM_ACTIVATION_KEYS : null}
        panActivationKeyCode={null}
        panOnDrag={spacePanning ? true : PAN_DEFAULT_BUTTONS}
        selectionOnDrag={!spacePanning}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={MULTI_SELECTION_KEYS}
        deleteKeyCode={null}
        onlyRenderVisibleElements
        className="canvas-surface [--xy-background-color:var(--surface-subtle)] [--xy-controls-button-background-color:var(--card)] [--xy-controls-button-background-color-hover:var(--accent)] [--xy-controls-button-color:var(--foreground)] [--xy-controls-button-border-color:var(--border)] [--xy-edge-stroke-default:var(--muted-foreground)] [--xy-edge-stroke-selected-default:var(--brand)]"
      >
        <CanvasZoomStyleSync paneRef={paneRef} />
        <Background gap={24} color="var(--border)" />
        <Controls
          showInteractive={false}
          fitViewOptions={FIT_VIEW_OPTIONS}
          className="overflow-hidden rounded-lg border border-border/80 shadow-sm"
        />
        {editor ? (
          <CanvasEditorToolbar
            nodeId={editor.nodeId}
            content={editor.content}
            anchorWidth={
              editorLayout?.primary.size.width ??
              images.videoSizes[editor.nodeId]?.width ??
              CANVAS_VIDEO_CARD_SIZE.width
            }
            bottomGap={editorLayout ? editorLayout.primary.height - editorLayout.height : 0}
          />
        ) : null}
      </ReactFlow>
    </CanvasContextMenu>
  );
}
