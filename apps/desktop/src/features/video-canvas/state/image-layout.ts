import type {
  CanvasExecutionResult,
  CanvasImageNode,
  CanvasVideoNode,
  CanvasWorkflow,
  VideoAsset,
} from "@meerkat/protocol";

/** 媒体节点统一视觉面积基准（等同 320×180 / 240×240），兼顾横竖画幅的视觉均衡。 */
const CANVAS_CARD_TARGET_AREA = 320 * 180;
/** 约束极端细长素材的卡片外框比例（1:2 ～ 2.4:1，容纳 21:9），超出时由内部 object-contain 完整展示。 */
const CANVAS_CARD_MIN_ASPECT_RATIO = 0.5;
const CANVAS_CARD_MAX_ASPECT_RATIO = 2.4;

export interface CanvasImageDimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * 按统一视觉面积和比例上下限计算媒体卡片尺寸，保证不同画幅及图片/视频节点体量一致。
 * @param ratio 原始宽高比（width / height），非正或非有限值时回退到 1:1。
 * @returns 取整后的画布卡片宽高。
 */
export function canvasCardSizeFromRatio(ratio: number): CanvasImageDimensions {
  const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  const clamped = Math.min(
    CANVAS_CARD_MAX_ASPECT_RATIO,
    Math.max(CANVAS_CARD_MIN_ASPECT_RATIO, safeRatio),
  );
  const width = Math.round(Math.sqrt(CANVAS_CARD_TARGET_AREA * clamped));
  const height = Math.round(width / clamped);
  return { width, height };
}

function parsePixelSizeRatio(value?: string): number | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d+)\s*[xX×]\s*(\d+)$/);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? width / height : null;
}

function parseAspectRatioValue(value?: string): number | null {
  if (!value) return null;
  const [width, height] = value.split(":").map(Number);
  return width && height && width > 0 && height > 0 ? width / height : null;
}

function resolveMediaAspectRatio(
  dimensions: CanvasImageDimensions | null,
  pixelSize: string | undefined,
  aspectRatio: string | undefined,
  fallbackRatio: number,
): number {
  if (dimensions && dimensions.width > 0 && dimensions.height > 0) {
    return dimensions.width / dimensions.height;
  }
  return parsePixelSizeRatio(pixelSize) ?? parseAspectRatioValue(aspectRatio) ?? fallbackRatio;
}

/** 图片节点缺省使用 1:1 等面积卡片尺寸（240×240）。 */
export const CANVAS_IMAGE_CARD_SIZE: CanvasImageDimensions = canvasCardSizeFromRatio(1);

/** 视频节点缺省使用 16:9 等面积卡片尺寸（320×180）。 */
export const CANVAS_VIDEO_CARD_SIZE: CanvasImageDimensions = canvasCardSizeFromRatio(16 / 9);

/**
 * 根据视频实际比例或生成参数计算画布卡片尺寸，与图片节点共用统一视觉面积基准。
 * @param node 视频业务节点，用于在尚无视频文件时读取草稿中的尺寸或画幅参数。
 * @param video 当前可用视频素材元数据。
 * @param measured 客户端加载视频元数据后补测的真实分辨率映射。
 * @returns 等面积约束后的画布卡片宽高。
 */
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
  const parameters = node.config.generation?.actions["generate-video"].parameters;
  const ratio = resolveMediaAspectRatio(
    dimensions,
    parameters?.size,
    parameters?.aspectRatio,
    16 / 9,
  );
  return canvasCardSizeFromRatio(ratio);
}

/** 单张图片在画布中的展示范围，候选展开时按水平序列排布。 */
export interface CanvasImageTileLayout {
  readonly asset: VideoAsset | null;
  readonly result: CanvasExecutionResult | null;
  readonly size: CanvasImageDimensions;
  readonly dimensions: CanvasImageDimensions | null;
  readonly x: number;
  readonly width: number;
  readonly height: number;
}

/** 一个业务节点的只读图片展示；primary 锚定端口与编辑区，整体范围包含展开候选。 */
export interface CanvasImageLayout extends CanvasImageDimensions {
  readonly primary: CanvasImageTileLayout;
  readonly tiles: readonly CanvasImageTileLayout[];
  readonly executionId: string | null;
  readonly count: number;
  readonly expanded: boolean;
  readonly canExpand: boolean;
  readonly stackOffset: number;
}

function displaySize(
  dimensions: CanvasImageDimensions | null,
  customSize?: string,
  aspectRatio?: string,
): CanvasImageDimensions {
  return canvasCardSizeFromRatio(resolveMediaAspectRatio(dimensions, customSize, aspectRatio, 1));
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
    const parameters = node.config.generation?.actions["generate-image"].parameters;
    const size = displaySize(dimensions, parameters?.customSize, parameters?.aspectRatio);
    return {
      asset: image,
      result,
      size,
      dimensions,
      x,
      width: size.width,
      height: size.height,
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
    count,
    expanded,
    canExpand: alternatives.length > 0,
    stackOffset,
    width: Math.max(...tiles.map((item) => item.x + item.width)) + stackOffset,
    height: Math.max(...tiles.map((item) => item.height)) + stackOffset,
  };
}
