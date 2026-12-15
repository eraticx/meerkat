import { canvasImageUrl } from "@meerkat/local-client";
import type { CanvasVideoNode } from "@meerkat/protocol";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { CanvasDocument } from "../hooks/use-canvas-document";
import type { CanvasExecutionView } from "../hooks/use-canvas-execution";
import { addCanvasReference, removeCanvasReferences, videoNodeFirstFrame } from "../state/draft";
import { CanvasAssetPicker } from "./asset-picker";

/** 管理视频节点的标题和唯一 PNG 首帧。上传和选择素材都只改变草稿。 */
export function CanvasVideoNodeEditor({
  projectId,
  node,
  document,
  execution,
}: {
  readonly projectId: string;
  readonly node: CanvasVideoNode;
  readonly document: CanvasDocument;
  readonly execution: CanvasExecutionView;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const disabled = Boolean(
    execution.busy || document.workflow?.lockedNodeIds.includes(node.nodeId),
  );
  const { reference, image } = videoNodeFirstFrame(document.draft, document.workflow, node.nodeId);
  const source = reference?.source;
  const sourceTitle =
    source?.kind === "node-output"
      ? document.draft.nodes.find((item) => item.nodeId === source.nodeId)?.config.title
      : null;
  const model = node.config.generation?.actions["generate-video"].model;
  const specification = document.models.videoModels.find(
    (item) => item.providerId === model?.providerId && item.modelConfigId === model.modelConfigId,
  )?.specification;
  const limits = specification?.firstFrame;
  const acceptsFrame = !specification || specification.operations.includes("first-frame-to-video");
  return (
    <section className="space-y-3">
      <label className="block space-y-1 text-xs">
        <span>标题</span>
        <input
          className="w-full rounded-md border bg-background p-2 text-sm"
          value={node.config.title}
          maxLength={200}
          disabled={disabled}
          onChange={(event) => {
            const title = event.target.value || "视频";
            document.change((definition) => ({
              ...definition,
              nodes: definition.nodes.map((item) =>
                item.nodeId === node.nodeId ? { ...node, config: { ...node.config, title } } : item,
              ),
            }));
          }}
        />
      </label>
      {acceptsFrame ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            上传 PNG 首帧
          </Button>
          <input
            ref={input}
            type="file"
            hidden
            accept="image/png"
            disabled={disabled}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void execution.importImage(file);
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            aria-expanded={assetsOpen}
            onClick={() => setAssetsOpen((open) => !open)}
          >
            项目 PNG
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">所选模型仅支持文生视频。</p>
      )}
      {acceptsFrame && assetsOpen ? (
        <CanvasAssetPicker
          projectId={projectId}
          disabled={disabled}
          mediaType="image/png"
          currentLabel="设为首帧"
          onError={document.report}
          onCurrent={(assetId) => {
            if (
              document.change((definition) =>
                addCanvasReference(definition, node.nodeId, { kind: "asset", assetId }),
              )
            )
              setAssetsOpen(false);
          }}
        />
      ) : null}
      {reference ? (
        <div className="flex items-center gap-2 rounded-md border p-2">
          {image ? (
            <img
              src={canvasImageUrl(projectId, image.id)}
              alt="视频首帧"
              className="size-10 rounded object-cover"
            />
          ) : null}
          <span className="min-w-0 flex-1 truncate text-xs">
            {sourceTitle ?? image?.fileName ?? "已选择首帧"}
            {image?.width && image.height ? ` · ${image.width}×${image.height}` : null}
          </span>
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() =>
              document.change((definition) =>
                removeCanvasReferences(definition, new Set([reference.id])),
              )
            }
          >
            移除
          </Button>
        </div>
      ) : acceptsFrame ? (
        <p className="text-xs text-muted-foreground">也可将图片节点的输出连到此节点作为首帧。</p>
      ) : null}
      {image && image.mediaType !== "image/png" ? (
        <p className="text-xs text-amber-600">当前首帧须换成 PNG 图片。</p>
      ) : null}
      {limits ? (
        <p className="text-xs text-muted-foreground">
          单张 PNG，宽高各 {limits.minDimension}–{limits.maxDimension} 像素，最多{" "}
          {limits.maxBytes.toLocaleString()} 字节。
          {limits.aspectRatio
            ? `宽高比 ${limits.aspectRatio.min}–${limits.aspectRatio.max}。`
            : null}
          {specification?.format === "seconds-size"
            ? "发送时自动适配输出尺寸，画幅不同时居中裁切。"
            : null}
        </p>
      ) : null}
    </section>
  );
}
