import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type Ref,
  type SetStateAction,
} from "react";
import {
  Background,
  Controls,
  NodeToolbar,
  Position,
  ReactFlow,
  SelectionMode,
  useViewport,
  type Edge,
  type Node,
  type NodeChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { canvasImageUrl } from "@meerkat/local-client";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import type { CanvasImages } from "../hooks/use-canvas-images";
import { CANVAS_VIDEO_CARD_SIZE } from "../state/image-layout";
import { CanvasContextMenu } from "./canvas-context-menu";
import { CanvasGroupCard, CanvasImageCard, type CanvasImageFlowNode } from "./image-card";
import { canvasExecutionDisplayStatus, canvasStatusLabels } from "./execution-status";
import { CanvasVideoCard, type CanvasVideoFlowNode } from "./video-card";

type FlowNode = CanvasImageFlowNode | CanvasVideoFlowNode | Node<{ label: string }, "canvas-group">;
const nodeTypes = {
  "canvas-image": CanvasImageCard,
  "canvas-video": CanvasVideoCard,
  "canvas-group": CanvasGroupCard,
};
const DEFAULT_VIEWPORT = { x: 0, y: 0, zoom: 1 } as const;
const FIT_VIEW_OPTIONS = { padding: 0.2, maxZoom: 1 } as const;

/** 画布视图暴露的只读命令接口；视口仅在前端维护，不参与布局持久化。 */
export interface CanvasSurfaceHandle {
  /** 返回当前可见画布中心的绝对坐标；画布容器尚未就绪时返回 null。 */
  getViewportCenter: () => { readonly x: number; readonly y: number } | null;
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
  const flow = useRef<ReactFlowInstance<FlowNode> | null>(null);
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
  const [measuredById, setMeasuredById] = useState<
    Record<string, { readonly width: number; readonly height: number }>
  >({});
  const [draggingIds, setDraggingIds] = useState<ReadonlySet<string>>(() => new Set());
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
  // 保存坐标统一为绝对坐标，只有画布库投影使用相对于 parentId 的位置。
  const nodes: FlowNode[] = useMemo(() => {
    const layout = document.layout;
    const groups: FlowNode[] = (layout?.groups ?? []).map((group) => {
      const members = Object.entries(layout?.positions ?? {}).filter(
        ([, point]) => point.groupId === group.id,
      );
      const measured = measuredById[group.id];
      const dragging = draggingIds.has(group.id);
      return {
        id: group.id,
        type: "canvas-group",
        data: { label: group.title },
        position: { x: group.x, y: group.y },
        ...(measured ? { measured } : {}),
        ...(dragging ? { dragging: true } : {}),
        style: {
          width: Math.max(
            group.width,
            ...members.map(([id, point]) => point.x - group.x + images.size(id).width + 24),
          ),
          height: Math.max(
            group.height,
            ...members.map(([id, point]) => point.y - group.y + images.size(id).height + 24),
          ),
        },
        selected: selected.includes(group.id),
      };
    });
    const flowMedia = document.draft.nodes.flatMap<FlowNode>((item) => {
      if (item.nodeType !== "image" && item.nodeType !== "video") return [];
      const point = images.position(item.nodeId);
      const parent = layout?.groups.find((group) => group.id === point.groupId);
      const measured = measuredById[item.nodeId];
      const dragging = draggingIds.has(item.nodeId);
      const locked = document.workflow?.lockedNodeIds.includes(item.nodeId) ?? false;
      const unavailable = document.workflow?.unavailableNodeIds.includes(item.nodeId) ?? false;
      const common = {
        id: item.nodeId,
        ...(measured ? { measured } : {}),
        ...(dragging ? { dragging: true } : {}),
        position: { x: point.x - (parent?.x ?? 0), y: point.y - (parent?.y ?? 0) },
        ...(parent ? { parentId: parent.id } : {}),
        selected: selected.includes(item.nodeId),
      };
      if (item.nodeType === "video") {
        const record = document.workflow?.latestExecutions.find(
          (execution) => execution.nodeId === item.nodeId && execution.action === "generate-video",
        );
        const saved = document.workflow?.definition.nodes.find(
          (node) => node.nodeId === item.nodeId,
        );
        const sameSource =
          saved?.nodeType === "video" &&
          saved.selectedResultId === item.selectedResultId &&
          saved.config.content?.assetId === item.config.content?.assetId;
        const videoSize = images.videoSizes[item.nodeId] ?? CANVAS_VIDEO_CARD_SIZE;
        return [
          {
            ...common,
            width: videoSize.width,
            height: videoSize.height,
            style: { width: videoSize.width, height: videoSize.height },
            type: "canvas-video",
            data: {
              projectId,
              title: item.config.title,
              video: (sameSource ? document.workflow?.currentVideos[item.nodeId] : null) ?? null,
              size: videoSize,
              status:
                record && record.status !== "completed"
                  ? canvasExecutionDisplayStatus(record)
                  : null,
              locked,
              unavailable,
              onMeasure: images.measure,
            },
          },
        ];
      }
      const display = images.layouts[item.nodeId];
      if (!display) return [];
      const imageExecution = document.workflow?.latestExecutions.find(
        (record) => record.nodeId === item.nodeId && record.action === "generate-image",
      );
      const promptStatus = document.workflow?.latestExecutions.find(
        (record) => record.nodeId === item.nodeId && record.action === "optimize-prompt",
      );
      return [
        {
          ...common,
          type: "canvas-image",
          width: display.width,
          height: display.height,
          style: { width: display.width, height: display.height },
          data: {
            projectId,
            title: item.config.title,
            layout: display,
            imageStatus:
              imageExecution && imageExecution.status !== "completed"
                ? canvasStatusLabels[imageExecution.status]
                : null,
            promptStatus: promptStatus ? canvasStatusLabels[promptStatus.status] : null,
            locked,
            selectDisabled: document.conflict || document.saving || locked,
            unavailable,
            onPreview: (asset) => onPreview(canvasImageUrl(projectId, asset.id), item.config.title),
            onSelect: (result) => {
              void document.selectMedia(item.nodeId, result).catch(document.report);
            },
            onToggle: () => images.toggle(item.nodeId),
            onMeasure: images.measure,
          },
        },
      ];
    });
    return [...groups, ...flowMedia];
  }, [
    document.draft,
    document.layout,
    document.workflow,
    document.saving,
    document.conflict,
    document.selectMedia,
    document.report,
    projectId,
    selected,
    images.layouts,
    images.videoSizes,
    images.position,
    images.size,
    images.toggle,
    images.measure,
    onPreview,
    measuredById,
    draggingIds,
  ]);
  const edges: Edge[] = useMemo(
    () =>
      document.draft.references.flatMap((reference) =>
        reference.source.kind === "node-output"
          ? [
              {
                id: reference.id,
                source: reference.source.nodeId,
                target: reference.targetNodeId,
                selected: selectedEdges.includes(reference.id),
                animated: document.workflow?.lockedReferenceIds.includes(reference.id) ?? false,
                style: { stroke: "var(--muted-foreground)" },
              },
            ]
          : [],
      ),
    [document.draft.references, selectedEdges, document.workflow?.lockedReferenceIds],
  );
  const moveNodes = (changes: NodeChange<FlowNode>[]) => {
    const dimensionChanges = changes.filter(
      (change): change is Extract<NodeChange<FlowNode>, { type: "dimensions" }> =>
        change.type === "dimensions" && change.dimensions !== undefined,
    );
    if (dimensionChanges.length) {
      setMeasuredById((old) => {
        let next: typeof old | null = null;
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
          const active = old.has(change.id);
          if (change.dragging && !active) {
            next ??= new Set(old);
            next.add(change.id);
          } else if (!change.dragging && active) {
            next ??= new Set(old);
            next.delete(change.id);
          }
        }
        return next ?? old;
      });
    }
    if (!movements.length || !document.layout) return;
    const currentLayout = document.layout;
    const moved = movements.some((change) => {
      if (!change.position) return false;
      const group = currentLayout.groups.find((item) => item.id === change.id);
      if (group) return group.x !== change.position.x || group.y !== change.position.y;
      const previous = currentLayout.positions[change.id] ?? images.position(change.id);
      const parent = currentLayout.groups.find((item) => item.id === previous.groupId);
      const nextX = change.position.x + (parent?.x ?? 0);
      const nextY = change.position.y + (parent?.y ?? 0);
      return previous.x !== nextX || previous.y !== nextY;
    });
    if (!moved) return;
    document.changeLayout((layout) => {
      const next = structuredClone(layout);
      for (const change of movements) {
        if (!change.position) continue;
        const group = next.groups.find((item) => item.id === change.id);
        if (group) {
          const dx = change.position.x - group.x;
          const dy = change.position.y - group.y;
          for (const point of Object.values(next.positions))
            if (point.groupId === group.id) {
              point.x += dx;
              point.y += dy;
            }
          group.x = change.position.x;
          group.y = change.position.y;
        } else {
          const previous = next.positions[change.id];
          const parent = next.groups.find((item) => item.id === previous?.groupId);
          next.positions[change.id] = {
            x: change.position.x + (parent?.x ?? 0),
            y: change.position.y + (parent?.y ?? 0),
            ...(parent ? { groupId: parent.id } : {}),
          };
        }
      }
      return next;
    });
  };

  const editorLayout = editor ? images.layouts[editor.nodeId] : undefined;
  if (!document.layout) return null;
  return (
    <CanvasContextMenu
      disabled={!document.workflow}
      shouldOpen={(event) => {
        // 仅画布空白处打开；节点、连线、选区和控件上的右键不弹出菜单。
        const target = event.target as Element;
        if (!flow.current || !target.classList.contains("react-flow__pane")) return false;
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
      <ReactFlow<FlowNode>
        ref={paneRef}
        proOptions={{ hideAttribution: true }}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={moveNodes}
        onNodeClick={(_, node) => {
          if (node.type === "canvas-image" || node.type === "canvas-video") onOpenEditor(node.id);
        }}
        onKeyDown={(event) => {
          const target = event.target;
          if (
            (event.key === "Enter" || event.key === " ") &&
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
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={["Shift", "Meta", "Control"]}
        deleteKeyCode={null}
        onlyRenderVisibleElements
        className="[--xy-background-color:var(--surface-subtle)] [--xy-controls-button-background-color:var(--card)] [--xy-controls-button-background-color-hover:var(--accent)] [--xy-controls-button-color:var(--foreground)] [--xy-controls-button-border-color:var(--border)] [--xy-edge-stroke-default:var(--muted-foreground)] [--xy-edge-stroke-selected-default:var(--brand)]"
      >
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
