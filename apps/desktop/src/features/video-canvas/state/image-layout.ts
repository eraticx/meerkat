import type {
  CanvasExecutionModelSnapshot,
  CanvasExecutionResult,
  CanvasImageNode,
  CanvasVideoNode,
  CanvasWorkflow,
  VideoAsset,
} from "@meerkat/protocol";

/** 视频节点缺省使用 16:9 显示范围，加载出真实视频尺寸后按实际比例自适应。 */
export const CANVAS_VIDEO_CARD_SIZE = { width: 320, height: 180 } as const;

export interface CanvasImageDimensions {
  readonly width: number;
  readonly height: number;
}

/** 根据视频实际分辨率或配置的画幅计算画布卡片尺寸，避免固定比例产生黑边。 */
export function canvasVideoCardSize(
  node: CanvasVideoNode,
  video: VideoAsset | null,
  measured: Readonly<Record<string, CanvasImageDimensions>>,
): CanvasImageDimensions {
  const dimensions =
    video?.width && video.height
      ? { width: video.width, height: video.height }
      : video
        ? (measured[video.id] ?? null)
        : null;
  if (dimensions && dimensions.width > 0 && dimensions.height > 0) {
    const scale = 320 / Math.max(dimensions.width, dimensions.height);
    return {
      width: Math.round(dimensions.width * scale),
      height: Math.round(dimensions.height * scale),
    };
  }
  const aspectRatio = node.config.generation?.actions["generate-video"].parameters.aspectRatio;
  const [width, height] = (aspectRatio ?? "16:9").split(":").map(Number);
  const ratio = width && height ? width / height : 16 / 9;
  return ratio >= 1
    ? { width: 320, height: Math.round(320 / ratio) }
    : { width: Math.round(320 * ratio), height: 320 };
}

/** 图片本身与工具区的显示范围；极窄图片的工具区移到下方，不改变图片比例。 */
export interface CanvasImageTileLayout {
  readonly asset: VideoAsset | null;
  readonly result: CanvasExecutionResult | null;
  readonly size: CanvasImageDimensions;
  readonly dimensions: CanvasImageDimensions | null;
  readonly x: number;
  readonly width: number;
  readonly height: number;
  readonly toolsBelow: boolean;
}

/** 一个业务节点的只读图片展示；primary 锚定端口与编辑区，整体范围包含展开候选。 */
export interface CanvasImageLayout extends CanvasImageDimensions {
  readonly primary: CanvasImageTileLayout;
  readonly tiles: readonly CanvasImageTileLayout[];
  readonly executionId: string | null;
  /** 主图所属生成批次的模型快照，导入和空节点无来源快照。 */
  readonly model: CanvasExecutionModelSnapshot | null;
  readonly count: number;
  readonly expanded: boolean;
  readonly canExpand: boolean;
  readonly stackOffset: number;
}

function displaySize(
  dimensions: CanvasImageDimensions | null,
  aspectRatio?: string,
): CanvasImageDimensions {
  if (dimensions) {
    const scale = 480 / Math.max(dimensions.width, dimensions.height);
    return { width: dimensions.width * scale, height: dimensions.height * scale };
  }
  const [width, height] = (aspectRatio ?? "1:1").split(":").map(Number);
  const ratio = width && height ? width / height : 1;
  return ratio >= 1 ? { width: 256, height: 256 / ratio } : { width: 256 * ratio, height: 256 };
}

/**
 * 根据本地内容来源和已读取的同轮候选计算几何；不隐式选择历史图或持久化展开状态。
 * measured 只补足素材缺省宽高；expandedExecutionId 变化后新一轮自动回到收起态。
 */
export function canvasImageLayout(
  node: CanvasImageNode,
  workflow: CanvasWorkflow | null,
  expandedExecutionId: string | undefined,
  measured: Readonly<Record<string, CanvasImageDimensions>>,
): CanvasImageLayout {
  const saved = workflow?.definition.nodes.find((item) => item.nodeId === node.nodeId);
  const savedSource =
    saved?.selectedResultId === node.selectedResultId &&
    JSON.stringify(saved.config.content) === JSON.stringify(node.config.content);
  const projected = workflow?.imageGroups[node.nodeId];
  const group =
    node.selectedResultId &&
    projected?.results.some((result) => result.id === node.selectedResultId)
      ? projected
      : undefined;
  const results = group?.results.filter((result) => result.available && result.asset) ?? [];
  const selected = results.find((result) => result.id === node.selectedResultId);
  const asset =
    selected?.asset ?? (savedSource ? workflow?.currentImages[node.nodeId] : null) ?? null;
  const alternatives = results.filter((result) => result.id !== node.selectedResultId);
  const expanded = Boolean(
    group && expandedExecutionId === group.executionId && alternatives.length,
  );
  const tile = (
    image: VideoAsset | null,
    result: CanvasExecutionResult | null,
    x: number,
  ): CanvasImageTileLayout => {
    const dimensions =
      image?.width && image.height
        ? { width: image.width, height: image.height }
        : image
          ? (measured[image.id] ?? null)
          : null;
    const size = displaySize(
      dimensions,
      node.config.generation?.actions["generate-image"].parameters.aspectRatio,
    );
    const toolsBelow = size.width < 200;
    return {
      asset: image,
      result,
      size,
      dimensions,
      x,
      width: toolsBelow ? Math.max(220, size.width) : size.width,
      height: size.height + (toolsBelow && image ? 40 : 0),
      toolsBelow,
    };
  };
  const primary = tile(asset, selected ?? null, 0);
  const tiles = [primary];
  let nextX = primary.width + 16;
  if (expanded)
    for (const result of alternatives) {
      const next = tile(result.asset, result, nextX);
      tiles.push(next);
      nextX += next.width + 16;
    }
  const count = group ? results.length : asset ? 1 : 0;
  const stackOffset = !expanded && count > 1 ? Math.min(2, count - 1) * 8 : 0;
  return {
    primary,
    tiles,
    executionId: group?.executionId ?? null,
    model: group?.model ?? null,
    count,
    expanded,
    canExpand: alternatives.length > 0,
    stackOffset,
    width: Math.max(...tiles.map((item) => item.x + item.width)) + stackOffset,
    height: Math.max(...tiles.map((item) => item.height)) + stackOffset,
  };
}
