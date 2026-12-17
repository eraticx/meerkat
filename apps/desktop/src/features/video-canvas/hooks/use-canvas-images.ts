import type { CanvasLayout } from "@meerkat/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CanvasDocument } from "./use-canvas-document";
import {
  CANVAS_IMAGE_CARD_SIZE,
  CANVAS_VIDEO_CARD_SIZE,
  canvasImageLayout,
  canvasVideoCardSize,
  type CanvasImageDimensions,
  type CanvasImageLayout,
} from "../state/image-layout";

/** 当前页面的展开状态和加载尺寸；生成批次变化即收起，不写入业务定义或布局文件。 */
export function useCanvasImages(document: CanvasDocument) {
  const [expanded, setExpanded] = useState<Record<string, string>>({});
  const [measured, setMeasured] = useState<Record<string, CanvasImageDimensions>>({});
  const layouts = useMemo(() => {
    const next: Record<string, CanvasImageLayout> = {};
    for (const node of document.draft.nodes)
      if (node.nodeType === "image")
        next[node.nodeId] = canvasImageLayout(
          node,
          document.workflow,
          expanded[node.nodeId],
          measured,
        );
    return next;
  }, [document.draft, document.workflow, expanded, measured]);
  const videoSizes = useMemo(() => {
    const next: Record<string, CanvasImageDimensions> = {};
    for (const node of document.draft.nodes) {
      if (node.nodeType !== "video") continue;
      const saved = document.workflow?.definition.nodes.find((item) => item.nodeId === node.nodeId);
      const sameSource =
        saved?.nodeType === "video" &&
        saved.selectedResultId === node.selectedResultId &&
        saved.config.content?.assetId === node.config.content?.assetId;
      const video = (sameSource ? document.workflow?.currentVideos[node.nodeId] : null) ?? null;
      next[node.nodeId] = canvasVideoCardSize(node, video, measured);
    }
    return next;
  }, [document.draft, document.workflow, measured]);
  useEffect(() => {
    setExpanded((old) => {
      const entries = Object.entries(old).filter(
        ([id, executionId]) => layouts[id]?.executionId === executionId && layouts[id]?.canExpand,
      );
      return entries.length === Object.keys(old).length ? old : Object.fromEntries(entries);
    });
  }, [layouts]);
  const toggle = useCallback(
    (nodeId: string) => {
      const layout = layouts[nodeId];
      if (!layout?.executionId || !layout.canExpand) return;
      const executionId = layout.executionId;
      setExpanded((old) => {
        if (old[nodeId] !== executionId) return { ...old, [nodeId]: executionId };
        return Object.fromEntries(Object.entries(old).filter(([id]) => id !== nodeId));
      });
    },
    [layouts],
  );
  const measure = useCallback((assetId: string, dimensions: CanvasImageDimensions) => {
    if (!(dimensions.width > 0 && dimensions.height > 0)) return;
    setMeasured((old) =>
      old[assetId]?.width === dimensions.width && old[assetId]?.height === dimensions.height
        ? old
        : { ...old, [assetId]: dimensions },
    );
  }, []);
  /** 图片候选展开时使用整体范围，视频使用按实际比例计算的卡片尺寸。 */
  const size = useCallback(
    (nodeId: string): CanvasImageDimensions => {
      const layout = layouts[nodeId];
      if (layout) return layout;
      const videoSize = videoSizes[nodeId];
      if (videoSize) return videoSize;
      return document.draft.nodes.some(
        (node) => node.nodeId === nodeId && node.nodeType === "video",
      )
        ? CANVAS_VIDEO_CARD_SIZE
        : CANVAS_IMAGE_CARD_SIZE;
    },
    [document.draft.nodes, layouts, videoSizes],
  );
  /** 布局缺省时依次按真实显示范围放置，避免宽图沿用固定间距互相覆盖。 */
  const position = useCallback(
    (nodeId: string): CanvasLayout["positions"][string] => {
      const saved = document.layout?.positions[nodeId];
      if (saved) return saved;
      let x = 80;
      for (const node of document.draft.nodes) {
        if (node.nodeId === nodeId) break;
        if (node.nodeType === "image")
          x += (layouts[node.nodeId]?.width ?? CANVAS_IMAGE_CARD_SIZE.width) + 44;
        else if (node.nodeType === "video")
          x += (videoSizes[node.nodeId]?.width ?? CANVAS_VIDEO_CARD_SIZE.width) + 44;
      }
      return { x, y: 80 };
    },
    [document.layout, document.draft, layouts, videoSizes],
  );
  return { layouts, videoSizes, toggle, measure, position, size };
}
export type CanvasImages = ReturnType<typeof useCanvasImages>;
