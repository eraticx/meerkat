import type { Edge, Node, NodePositionChange } from "@xyflow/react";
import { canvasImageUrl } from "@meerkat/local-client";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import type { CanvasImages } from "../hooks/use-canvas-images";
import { CANVAS_VIDEO_CARD_SIZE } from "../state/image-layout";
import { canvasExecutionDisplayStatus, canvasStatusLabels } from "./execution-status";
import type { CanvasImageFlowNode } from "./image-card";
import type { CanvasVideoFlowNode } from "./video-card";

export type CanvasFlowNode =
  CanvasImageFlowNode | CanvasVideoFlowNode | Node<{ label: string }, "canvas-group">;

export type CanvasNodeMeasuredMap = Readonly<
  Record<string, { readonly width: number; readonly height: number }>
>;

type CanvasLayoutState = NonNullable<CanvasDocument["layout"]>;

/**
 * 将业务草稿、执行状态与布局坐标投影为 React Flow 节点列表。
 * 持久化坐标统一为绝对坐标，仅在投影分组子节点时转换为相对于父分组的坐标。
 */
export function projectCanvasFlowNodes({
  projectId,
  document,
  images,
  selected,
  measuredById,
  draggingIds,
  onPreview,
}: {
  readonly projectId: string;
  readonly document: CanvasDocument;
  readonly images: CanvasImages;
  readonly selected: readonly string[];
  readonly measuredById: CanvasNodeMeasuredMap;
  readonly draggingIds: ReadonlySet<string>;
  readonly onPreview: (src: string, alt: string) => void;
}): CanvasFlowNode[] {
  const layout = document.layout;
  const groups: CanvasFlowNode[] = (layout?.groups ?? []).map((group) => {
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

  const flowMedia = document.draft.nodes.flatMap<CanvasFlowNode>((item) => {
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
      const saved = document.workflow?.definition.nodes.find((node) => node.nodeId === item.nodeId);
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
              record && record.status !== "completed" ? canvasExecutionDisplayStatus(record) : null,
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
}

/** 将草稿中的节点输出引用投影为 React Flow 连线。 */
export function projectCanvasFlowEdges({
  references,
  selectedEdges,
  lockedReferenceIds,
}: {
  readonly references: CanvasDocument["draft"]["references"];
  readonly selectedEdges: readonly string[];
  readonly lockedReferenceIds?: readonly string[] | undefined;
}): Edge[] {
  return references.flatMap((reference) =>
    reference.source.kind === "node-output"
      ? [
          {
            id: reference.id,
            source: reference.source.nodeId,
            target: reference.targetNodeId,
            selected: selectedEdges.includes(reference.id),
            animated: lockedReferenceIds?.includes(reference.id) ?? false,
            style: { stroke: "var(--muted-foreground)" },
          },
        ]
      : [],
  );
}

/** 判断位置变更是否实际改变了任一分组或节点的绝对坐标。 */
export function hasCanvasLayoutMovements(
  layout: CanvasLayoutState,
  movements: readonly NodePositionChange[],
  fallbackPosition: CanvasImages["position"],
): boolean {
  return movements.some((change) => {
    if (!change.position) return false;
    const group = layout.groups.find((item) => item.id === change.id);
    if (group) return group.x !== change.position.x || group.y !== change.position.y;
    const previous = layout.positions[change.id] ?? fallbackPosition(change.id);
    const parent = layout.groups.find((item) => item.id === previous.groupId);
    const nextX = change.position.x + (parent?.x ?? 0);
    const nextY = change.position.y + (parent?.y ?? 0);
    return previous.x !== nextX || previous.y !== nextY;
  });
}

/** 将 React Flow 位置变更应用回绝对坐标布局，移动分组时同步平移组内成员。 */
export function applyCanvasLayoutMovements(
  layout: CanvasLayoutState,
  movements: readonly NodePositionChange[],
): CanvasLayoutState {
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
}
