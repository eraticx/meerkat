import { useCallback, useEffect, useRef, useState } from "react";
import { canvasImageUrl, listCanvasImages } from "@meerkat/local-client";
import type { CanvasImageQuery, VideoAsset } from "@meerkat/protocol";
import { Button } from "@/components/ui/button";

/** 展开后分页读取项目图片，由调用方决定是否用作当前图或引用。 */
export function CanvasAssetPicker({
  projectId,
  disabled,
  mediaType,
  currentLabel = "用作当前图",
  onCurrent,
  onReference,
  onError,
}: {
  readonly projectId: string;
  readonly disabled: boolean;
  readonly mediaType?: CanvasImageQuery["mediaType"];
  readonly currentLabel?: string;
  readonly onCurrent: (assetId: string) => void;
  readonly onReference?: (assetId: string) => void;
  readonly onError: (cause: unknown) => void;
}) {
  const [images, setImages] = useState<VideoAsset[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(
    async (next?: string) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setLoading(true);
      try {
        const page = await listCanvasImages(
          projectId,
          { limit: 12, ...(next ? { cursor: next } : {}), ...(mediaType ? { mediaType } : {}) },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setImages((old) =>
          next
            ? [
                ...old,
                ...page.images.filter((image) => !old.some((value) => value.id === image.id)),
              ]
            : page.images,
        );
        setCursor(page.nextCursor);
      } catch (cause) {
        if (!controller.signal.aborted) onError(cause);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [projectId, mediaType, onError],
  );
  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  return (
    <section aria-label="项目图片" className="space-y-2 rounded-md border p-2">
      <div className="grid grid-cols-2 gap-2">
        {images.map((image) => (
          <div key={image.id} className="space-y-1 overflow-hidden rounded border p-1">
            <img
              className="h-20 w-full object-contain"
              src={canvasImageUrl(projectId, image.id)}
              alt={image.fileName}
              loading="lazy"
              decoding="async"
            />
            <p className="truncate text-[10px] text-muted-foreground" title={image.fileName}>
              {image.fileName}
            </p>
            <div className="flex flex-wrap gap-1">
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() => onCurrent(image.id)}
              >
                {currentLabel}
              </Button>
              {onReference ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => onReference(image.id)}
                >
                  引用
                </Button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
      {loading ? (
        <p className="text-xs text-muted-foreground">正在读取图片…</p>
      ) : images.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {mediaType === "image/png" ? "项目中还没有可用 PNG 图片。" : "项目中还没有可用图片。"}
        </p>
      ) : null}
      {cursor ? (
        <Button size="sm" variant="ghost" disabled={loading} onClick={() => void load(cursor)}>
          加载更多图片
        </Button>
      ) : null}
    </section>
  );
}
