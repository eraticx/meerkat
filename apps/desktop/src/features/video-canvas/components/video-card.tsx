import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from "@xyflow/react";
import type { VideoAsset } from "@meerkat/protocol";
import { SquarePlay } from "lucide-react";
import { useEffect } from "react";

import type { CanvasImageDimensions } from "../state/image-layout";
import { CanvasNodeHeader } from "./node-header";
import { CanvasVideoPlayer } from "./video-player";

export type CanvasVideoFlowNode = Node<
  {
    projectId: string;
    title: string;
    video: VideoAsset | null;
    size: CanvasImageDimensions;
    status: string | null;
    locked: boolean;
    unavailable: boolean;
    onMeasure: (assetId: string, dimensions: CanvasImageDimensions) => void;
  },
  "canvas-video"
>;

/** 展示当前可播放视频和最新执行状态，首帧连接只接受图片输出。 */
export function CanvasVideoCard({ id, data, selected }: NodeProps<CanvasVideoFlowNode>) {
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, updateNodeInternals, data.size.width, data.size.height]);

  return (
    <div
      className={`relative flex select-none flex-col overflow-visible rounded-xl border bg-card shadow-sm ${selected ? "border-brand ring-2 ring-brand/25" : "border-border"}`}
      style={data.size}
    >
      <Handle type="target" position={Position.Left} isConnectable={!data.locked} />
      <CanvasNodeHeader
        width={data.size.width}
        icon={<SquarePlay className="size-3 shrink-0" />}
        title={data.title}
        locked={data.locked}
      />
      {data.video ? (
        <CanvasVideoPlayer
          key={data.video.id}
          projectId={data.projectId}
          asset={data.video}
          className="min-h-0 flex-1 rounded-xl"
          interactiveCanvas
          onMeasure={(dimensions) => {
            if (data.video && (!data.video.width || !data.video.height)) {
              data.onMeasure(data.video.id, dimensions);
            }
          }}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <div
            className="flex items-center gap-2 text-xs text-muted-foreground"
            style={{ transform: "scale(var(--canvas-label-scale, 1))" }}
          >
            <SquarePlay className="size-5 shrink-0" aria-hidden="true" />
            <span>{data.unavailable ? "当前视频不可用" : "暂无视频"}</span>
          </div>
        </div>
      )}
      {data.status ? (
        <div
          className="pointer-events-none absolute bottom-0 left-0 origin-bottom-left p-2"
          style={{
            maxWidth: "calc(100% * var(--canvas-label-width-factor, 1))",
            transform: "scale(var(--canvas-label-scale, 1))",
          }}
        >
          <p className="w-fit max-w-full truncate rounded bg-card/90 px-1.5 py-0.5 text-[11px] text-muted-foreground shadow-xs">
            {data.status}
          </p>
        </div>
      ) : null}
    </div>
  );
}
