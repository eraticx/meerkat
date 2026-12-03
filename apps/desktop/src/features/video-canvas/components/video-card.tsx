import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from "@xyflow/react";
import type { VideoAsset } from "@meerkat/protocol";
import { LockKeyhole, SquarePlay } from "lucide-react";
import { useEffect } from "react";

import type { CanvasImageDimensions } from "../state/image-layout";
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
      className={`relative flex select-none flex-col overflow-visible rounded-xl border bg-card shadow-sm ${selected ? "border-primary ring-2 ring-primary/20" : "border-border"}`}
      style={data.size}
    >
      <Handle type="target" position={Position.Left} isConnectable={!data.locked} />
      <div className="absolute -top-7 left-0 flex h-5 w-full items-center gap-1.5 text-xs text-muted-foreground">
        <SquarePlay className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate" title={data.title}>
          {data.title}
        </span>
        {data.locked ? (
          <LockKeyhole className="size-3 shrink-0" aria-label="节点被执行锁定" />
        ) : null}
      </div>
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
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
          <SquarePlay className="size-5" aria-hidden="true" />
          {data.unavailable ? "当前视频不可用" : "暂无视频"}
        </div>
      )}
      {data.status ? (
        <p className="pointer-events-none absolute right-2 bottom-2 left-2 w-fit max-w-[calc(100%-1rem)] truncate rounded bg-card/90 px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {data.status}
        </p>
      ) : null}
    </div>
  );
}
