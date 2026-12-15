import { useState } from "react";
import { Download, Expand, LoaderCircle, Sparkles, WandSparkles } from "lucide-react";
import type { ImageItem } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { StoredImage } from "./message-images";

/** 单张结果卡片的展示状态与操作；序号从 1 开始，选中态属于当前编辑草稿。 */
interface ImageResultCardProps {
  readonly image: ImageItem["images"][number];
  readonly index: number;
  readonly description: string;
  readonly selected: boolean;
  readonly editing: boolean;
  readonly unavailable: boolean;
  readonly selectionDisabled: boolean;
  readonly onPreview: () => void;
  readonly onSave: () => void;
  /** 选择来源图片并聚焦修改要求；选择本身不提交生成请求。 */
  readonly onSelect: () => void;
}

/** 从实际尺寸约分得到比例，避免将模型默认比例或质量当作生成结果。 */
function imageAspectRatio(width: number, height: number): string {
  let divisor = width;
  let remainder = height;
  while (remainder) {
    [divisor, remainder] = [remainder, divisor % remainder];
  }
  return `${width / divisor}:${height / divisor}`;
}

/** 按真实比例展示保存后的原图；加载时显示状态，预览与保存独立于来源选择。 */
export function ImageResultCard({
  image,
  index,
  description,
  selected,
  editing,
  unavailable,
  selectionDisabled,
  onPreview,
  onSave,
  onSelect,
}: ImageResultCardProps) {
  const [settledImageId, setSettledImageId] = useState<string | null>(null);
  const [failedImageId, setFailedImageId] = useState<string | null>(null);
  const imageId = image.canonical.attachmentId;
  const missing = unavailable || failedImageId === imageId;
  const cannotSelect = selectionDisabled || missing;
  const loading = !missing && settledImageId !== imageId;
  return (
    <div
      className={cn(
        "group/image relative min-w-0 overflow-hidden rounded-3xl border bg-card transition-colors",
        selected || editing ? "border-primary ring-1 ring-primary" : "border-border/70",
      )}
    >
      <div
        className="relative bg-muted/20"
        style={{ aspectRatio: `${image.width} / ${image.height}` }}
      >
        {loading ? (
          <div
            role="status"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-muted/20 text-muted-foreground"
          >
            <LoaderCircle aria-hidden="true" className="size-6 motion-safe:animate-spin" />
            <span className="text-xs">{t("正在加载图片")}</span>
          </div>
        ) : null}
        <button
          type="button"
          aria-label={`预览第 ${index} 张原图`}
          disabled={missing}
          onClick={onPreview}
          className="flex size-full cursor-zoom-in items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
        >
          {missing ? (
            <span className="text-xs text-destructive">图片文件不可用</span>
          ) : (
            <StoredImage
              key={imageId}
              id={imageId}
              alt={`图片方案 ${index}：${description}`}
              previewWidth={960}
              loading="lazy"
              onLoad={() => setSettledImageId(imageId)}
              onError={() => {
                setSettledImageId(imageId);
                setFailedImageId(imageId);
              }}
              className={cn(
                "relative m-0 size-full max-h-none rounded-none border-0 object-contain transition-opacity",
                loading ? "opacity-0" : "opacity-100",
              )}
            />
          )}
        </button>
        {selected ? (
          <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-1 rounded-xl border bg-background/95 p-1 shadow-sm backdrop-blur-sm">
            <Button size="sm" variant="ghost" disabled={cannotSelect} onClick={onSelect}>
              <WandSparkles aria-hidden="true" />
              微调图片
            </Button>
            <div className="flex items-center gap-1">
              <Button
                size="icon-sm"
                variant="ghost"
                title="查看原图"
                aria-label="查看原图"
                disabled={missing}
                onClick={onPreview}
              >
                <Expand aria-hidden="true" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                title="保存原图"
                aria-label="保存原图"
                disabled={missing}
                onClick={onSave}
              >
                <Download aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : (
          <>
            <span className="pointer-events-none absolute left-3 top-3 rounded-md border bg-background/90 px-2 py-1 font-mono text-[11px] font-medium text-foreground opacity-0 backdrop-blur-sm transition-opacity group-hover/image:opacity-100 group-focus-within/image:opacity-100">
              #{String(index).padStart(2, "0")} · {imageAspectRatio(image.width, image.height)}
            </span>
            <Button
              size="icon-sm"
              variant="outline"
              className="absolute right-3 top-3 bg-background/90 opacity-0 transition-opacity group-hover/image:opacity-100 group-focus-within/image:opacity-100 focus-visible:opacity-100"
              title="保存原图"
              aria-label={`保存第 ${index} 张原图`}
              disabled={missing}
              onClick={onSave}
            >
              <Download aria-hidden="true" />
            </Button>
          </>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-2 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] text-muted-foreground">
            图片 {String(index).padStart(2, "0")} · {image.width} × {image.height}
          </p>
        </div>
        {editing ? (
          <span className="flex shrink-0 items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary">
            <LoaderCircle aria-hidden="true" className="size-3 animate-spin" />
            修改中
          </span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            disabled={cannotSelect}
            aria-pressed={selected}
            title={cannotSelect && !selected ? "当前无法选择图片进行编辑" : undefined}
            onClick={onSelect}
            className={selected ? "bg-primary/10 text-primary" : "text-muted-foreground"}
          >
            {selected ? "已选中" : "选此图"}
            <Sparkles aria-hidden="true" className="size-3.5" />
          </Button>
        )}
      </div>
    </div>
  );
}
