import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from "@xyflow/react";
import { canvasImageUrl } from "@meerkat/local-client";
import type { CanvasExecutionResult, VideoAsset } from "@meerkat/protocol";
import { Check, Download, Expand, ImageIcon, Images, Minimize2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type {
  CanvasImageDimensions,
  CanvasImageLayout,
  CanvasImageTileLayout,
} from "../state/image-layout";
import { CanvasNodeHeader } from "./node-header";

/** 图片组的只读画布投影；候选不是独立业务节点，所有内容修改交给 document。 */
export type CanvasImageFlowNode = Node<
  {
    projectId: string;
    title: string;
    layout: CanvasImageLayout;
    imageStatus: string | null;
    promptStatus: string | null;
    locked: boolean;
    selectDisabled: boolean;
    unavailable: boolean;
    onPreview: (asset: VideoAsset) => void;
    onSelect: (result: CanvasExecutionResult) => void;
    onToggle: () => void;
    onMeasure: (assetId: string, dimensions: CanvasImageDimensions) => void;
  },
  "canvas-image"
>;

function CanvasImageTile({
  tile,
  data,
  primary,
  selected,
}: {
  readonly tile: CanvasImageTileLayout;
  readonly data: CanvasImageFlowNode["data"];
  readonly primary: boolean;
  readonly selected: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const asset = tile.asset;
  return (
    <div
      className="absolute top-0"
      style={{ left: tile.x, width: tile.width, height: tile.height }}
    >
      <div
        className={`relative flex items-center justify-center overflow-hidden rounded-xl border bg-linear-to-br from-muted/80 to-card shadow-sm transition-shadow ${primary && selected ? "border-brand ring-2 ring-brand/25" : "border-border"}`}
        style={tile.size}
      >
        {asset && !failed ? (
          <img
            src={canvasImageUrl(data.projectId, asset.id)}
            alt={primary ? data.title : `${data.title} 候选图片`}
            loading="lazy"
            decoding="async"
            className="pointer-events-none size-full object-contain"
            draggable={false}
            onLoad={(event) => {
              if (!asset.width || !asset.height)
                data.onMeasure(asset.id, {
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                });
            }}
            onError={() => setFailed(true)}
          />
        ) : (
          <ImageIcon
            className="size-6 text-muted-foreground/50"
            style={{ transform: "scale(var(--canvas-label-scale, 1))" }}
            aria-label={data.unavailable || failed ? "当前图片不可用" : "空图片节点"}
          />
        )}
        {primary && (data.imageStatus || data.promptStatus) ? (
          <div
            className="pointer-events-none absolute bottom-0 left-0 origin-bottom-left p-2"
            style={{
              maxWidth: "calc(100% * var(--canvas-label-width-factor, 1))",
              transform: "scale(var(--canvas-label-scale, 1))",
            }}
          >
            <div className="flex flex-col items-start gap-1 text-[11px] text-muted-foreground">
              {data.imageStatus ? (
                <span className="max-w-full truncate rounded bg-card/90 px-1.5 py-0.5 shadow-xs">
                  图片生成：{data.imageStatus}
                </span>
              ) : null}
              {data.promptStatus ? (
                <span className="max-w-full truncate rounded bg-card/90 px-1.5 py-0.5 shadow-xs">
                  提示词优化：{data.promptStatus}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      <div
        className="nodrag nopan pointer-events-none absolute top-0 right-0 origin-top-right p-2"
        style={{
          width: "calc(100% * var(--canvas-label-width-factor, 1))",
          transform: "scale(var(--canvas-label-scale, 1))",
        }}
      >
        <div
          className="pointer-events-auto ml-auto flex w-fit max-w-full flex-wrap items-center justify-end gap-1"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {asset && !failed ? (
            <>
              <Button
                size="icon-sm"
                variant="secondary"
                className="opacity-0 transition-opacity group-hover/image:opacity-100 group-focus-within/image:opacity-100"
                aria-label={`预览 ${data.title}`}
                title="预览图片"
                onClick={() => data.onPreview(asset)}
              >
                <Expand />
              </Button>
              <a
                className="inline-flex size-7 items-center justify-center rounded-md bg-secondary text-secondary-foreground opacity-0 shadow-sm transition-opacity outline-none group-hover/image:opacity-100 group-focus-within/image:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                href={canvasImageUrl(data.projectId, asset.id, true)}
                download={asset.fileName}
                aria-label={`下载 ${data.title}`}
                title="下载图片"
              >
                <Download className="size-3.5" />
              </a>
            </>
          ) : null}
          {primary && data.layout.expanded ? (
            <span className="inline-flex h-7 items-center gap-1 rounded-md bg-secondary px-2 text-[11px] text-secondary-foreground">
              <Check className="size-3" />
              主图
            </span>
          ) : null}
          {primary && data.layout.canExpand ? (
            <Button
              size="sm"
              variant="secondary"
              className="h-7 gap-1 px-2 text-[11px]"
              aria-expanded={data.layout.expanded}
              aria-label={data.layout.expanded ? "收起图片组" : `展开 ${data.layout.count} 张图片`}
              onClick={data.onToggle}
            >
              {data.layout.expanded ? <Minimize2 /> : <Images />}
              {data.layout.expanded ? "收起" : `${data.layout.count} 张`}
            </Button>
          ) : null}
          {!primary && tile.result && asset && !failed ? (
            <Button
              size="sm"
              variant="secondary"
              className="h-7 px-2 text-[11px]"
              disabled={data.selectDisabled}
              onClick={() => {
                if (tile.result) data.onSelect(tile.result);
              }}
            >
              设为主图
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** 按实际比例显示主图及同轮候选；端口始终锚定主图，不随展开移到整排右侧。 */
export function CanvasImageCard({ id, data, selected }: NodeProps<CanvasImageFlowNode>) {
  const updateNodeInternals = useUpdateNodeInternals();
  const layout = data.layout;
  const primary = layout.primary;
  useEffect(() => {
    updateNodeInternals(id);
  }, [
    id,
    updateNodeInternals,
    layout.width,
    layout.height,
    primary.size.width,
    primary.size.height,
  ]);
  return (
    <div
      className="group/image relative select-none"
      style={{ width: layout.width, height: layout.height }}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={!data.locked}
        style={{ top: primary.size.height / 2 }}
      />
      <CanvasNodeHeader
        width={primary.width}
        icon={<ImageIcon className="size-3 shrink-0" />}
        title={data.title}
        meta={
          primary.dimensions ? (
            <span className="shrink-0 text-[10px] tabular-nums">
              {primary.dimensions.width} × {primary.dimensions.height}
            </span>
          ) : null
        }
        locked={data.locked}
      />
      {layout.stackOffset
        ? [8, 16]
            .filter((offset) => offset <= layout.stackOffset)
            .reverse()
            .map((offset) => (
              <div
                key={offset}
                aria-hidden
                className="pointer-events-none absolute rounded-xl border border-border bg-muted shadow-sm"
                style={{ left: offset, top: offset, ...primary.size }}
              />
            ))
        : null}
      {layout.tiles.map((tile, index) => (
        <CanvasImageTile
          key={tile.asset?.id ?? "empty"}
          tile={tile}
          data={data}
          primary={index === 0}
          selected={Boolean(selected)}
        />
      ))}
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={!data.locked}
        style={{
          left: primary.size.width,
          right: "auto",
          top: primary.size.height / 2,
          transform: "translate(-50%, -50%)",
        }}
      />
    </div>
  );
}

/** 分组只显示布局容器，不提供模型或内容操作；标题在画布放大时保持恒定屏幕字号。 */
export function CanvasGroupCard({ data }: NodeProps<Node<{ label: string }, "canvas-group">>) {
  return (
    <div className="relative h-full w-full rounded-xl border border-dashed border-primary/30 bg-primary/5">
      <div
        className="pointer-events-none absolute top-0 left-0 origin-top-left p-3 text-xs text-muted-foreground"
        style={{
          maxWidth: "calc(100% * var(--canvas-label-width-factor, 1))",
          transform: "scale(var(--canvas-label-scale, 1))",
        }}
      >
        <span className="block truncate" title={data.label}>
          {data.label}
        </span>
      </div>
    </div>
  );
}
