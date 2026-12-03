import { useCallback, useEffect, useRef, useState } from "react";
import { Images, LoaderCircle, RefreshCw, Search } from "lucide-react";
import { canvasImageUrl, listCanvasImages } from "@meerkat/local-client";
import type { VideoAsset } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";

/** 右侧资产工作区分页展示项目图片；预览不修改节点，刷新失败时保留已加载内容。 */
export function CanvasProjectAssets({
  projectId,
  onPreview,
}: {
  readonly projectId: string;
  readonly onPreview: (src: string, alt: string) => void;
}) {
  const [images, setImages] = useState<VideoAsset[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const request = useRef<AbortController | null>(null);
  const load = useCallback(
    async (next?: string) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setLoading(true);
      setError(null);
      try {
        const page = await listCanvasImages(
          projectId,
          { limit: 24, ...(next ? { cursor: next } : {}) },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setImages((old) =>
          next
            ? [...old, ...page.images.filter((image) => !old.some((item) => item.id === image.id))]
            : page.images,
        );
        setCursor(page.nextCursor);
      } catch {
        if (!controller.signal.aborted) setError("无法读取项目图片，请重试。");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [projectId],
  );
  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  const filtered = images.filter((image) =>
    image.fileName.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section aria-label="项目图片资产" className="flex min-h-0 flex-1 flex-col px-6 py-5">
      <div className="mb-5 flex shrink-0 items-center justify-between gap-3">
        <h2 className="text-base font-semibold">图片资产</h2>
        <Button
          size="icon-sm"
          variant="outline"
          aria-label="刷新图片资产"
          title="刷新图片资产"
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw />
        </Button>
      </div>
      <div className="relative mb-5 w-full max-w-xs shrink-0">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          aria-label="搜索已加载图片"
          placeholder="搜索已加载图片…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-9 w-full rounded-md border bg-card pr-3 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-1">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] items-start gap-4">
          {filtered.map((image) => (
            <button
              key={image.id}
              type="button"
              aria-label={`预览 ${image.fileName}`}
              title={image.fileName}
              onClick={() => onPreview(canvasImageUrl(projectId, image.id), image.fileName)}
              className="min-w-0 overflow-hidden rounded-xl border bg-card p-2 text-left transition-shadow outline-none hover:border-primary/40 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring"
            >
              <img
                src={canvasImageUrl(projectId, image.id)}
                alt=""
                className="aspect-square w-full rounded-lg bg-muted/40 object-contain"
                loading="lazy"
                decoding="async"
              />
              <span className="block min-w-0 px-1 pt-2 pb-1">
                <span className="block truncate text-sm">{image.fileName}</span>
                <span className="mt-1 block text-[10px] text-muted-foreground">
                  {image.width && image.height
                    ? `${image.width} × ${image.height}`
                    : image.mediaType.replace("image/", "").toUpperCase()}
                </span>
              </span>
            </button>
          ))}
        </div>
        {loading ? (
          <p
            role="status"
            className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground"
          >
            <LoaderCircle className="size-3.5 animate-spin" />
            正在读取图片…
          </p>
        ) : error ? (
          <div role="alert" className="space-y-2 py-4 text-center text-xs text-destructive">
            <p>{error}</p>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              重试
            </Button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-2 py-8 text-center text-xs leading-5 text-muted-foreground">
            <Images className="mx-auto mb-3 size-6 opacity-60" />
            <p>{query.trim() ? "已加载图片中没有匹配项" : "项目中还没有图片资产"}</p>
            {!query.trim() ? <p className="mt-1">导入或生成的图片会显示在这里</p> : null}
          </div>
        ) : null}
        {cursor && !error ? (
          <Button
            className="mx-auto mt-6 flex w-40"
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => void load(cursor)}
          >
            加载更多图片
          </Button>
        ) : null}
      </div>
    </section>
  );
}
