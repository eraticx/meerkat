import { Dialog } from "@base-ui/react/dialog";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { LoaderCircle, Maximize2, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";

import { MarkdownCodeBlock, MarkdownCopyButton } from "./markdown-code-block";
import { markdownPlugins } from "./markdown-plugins";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";

type DiagramState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly svg: string };

const INLINE_MIN_ZOOM = 0.5;
const INLINE_MAX_ZOOM = 2.5;
const MODAL_MIN_ZOOM = 0.5;
const MODAL_MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;

/**
 * 闭合围栏后通过官方 Mermaid 插件绘图；未完成或错误时保留源码及原文复制。
 * SVG 仅来自 strict 模式的 Mermaid，支持内联缩放与全屏查看，异步结果在内容变更或卸载后不回写。
 */
export function MarkdownMermaid({
  code,
  isIncomplete,
}: {
  readonly code: string;
  readonly isIncomplete: boolean;
}) {
  const { t } = useTranslation();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const generation = useRef(0);
  const inlineViewportRef = useRef<HTMLDivElement | null>(null);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [inlineBaseWidth, setInlineBaseWidth] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [modalZoom, setModalZoom] = useState(1);
  const [state, setState] = useState<DiagramState>({ status: "loading" });

  const intrinsicWidth = useMemo(
    () => (state.status === "ready" ? parseSvgIntrinsicWidth(state.svg) : null),
    [state],
  );

  useEffect(() => {
    setZoom(1);
    setInlineBaseWidth(null);
  }, [code]);

  useEffect(() => {
    const observer = new MutationObserver(() =>
      setDark(document.documentElement.classList.contains("dark")),
    );
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isIncomplete) return;
    let cancelled = false;
    setState({ status: "loading" });
    const diagram = markdownPlugins.mermaid.getMermaid({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: dark ? "dark" : "neutral",
      fontFamily: "system-ui, sans-serif",
      flowchart: { htmlLabels: false },
    });
    void diagram.render(`mermaid-${id}-${++generation.current}`, code).then(
      ({ svg }) => {
        if (!cancelled) setState({ status: "ready", svg });
      },
      () => {
        if (!cancelled) setState({ status: "error" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [code, isIncomplete, dark, id, attempt]);

  const adjustInlineZoom = (delta: number) => {
    if (zoom === 1 && inlineBaseWidth === null) {
      const measured = inlineViewportRef.current
        ?.querySelector("svg")
        ?.getBoundingClientRect().width;
      if (measured && measured > 0) setInlineBaseWidth(Math.round(measured));
    }
    setZoom((current) => clampZoom(current + delta, INLINE_MIN_ZOOM, INLINE_MAX_ZOOM));
  };

  const openFullscreen = () => {
    setModalZoom(1);
    setExpanded(true);
  };

  const attachModalViewport = useCallback((viewport: HTMLDivElement | null) => {
    if (!viewport) return;
    const handleWheel = (event: WheelEvent) => {
      if ((!event.ctrlKey && !event.metaKey) || event.deltaY === 0) return;
      event.preventDefault();
      setModalZoom((current) =>
        clampZoom(
          current + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP),
          MODAL_MIN_ZOOM,
          MODAL_MAX_ZOOM,
        ),
      );
    };
    // React 的委托 wheel 监听器是被动的，使用原生监听器避免同时缩放整个页面。
    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", handleWheel);
  }, []);

  const ready = !isIncomplete && state.status === "ready";
  const scaledInlineWidth =
    zoom !== 1
      ? inlineBaseWidth
        ? `${Math.round(inlineBaseWidth * zoom)}px`
        : `${Math.round(zoom * 100)}%`
      : undefined;
  const modalDiagramWidth = intrinsicWidth
    ? `${Math.round(intrinsicWidth * modalZoom)}px`
    : `${Math.round(modalZoom * 100)}%`;

  return (
    <div className="my-3.5 min-w-0 rounded-xl border border-border/80 bg-muted/25 p-3">
      <div
        data-response-quote-excluded
        className="mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground select-none"
      >
        <span>{t(isIncomplete ? "正在生成图表" : "Mermaid 图表")}</span>
        <div className="flex items-center gap-0.5">
          {ready ? (
            <>
              <Button
                variant="ghost"
                size="icon-xs"
                title={t("缩小")}
                aria-label={t("缩小")}
                disabled={zoom <= INLINE_MIN_ZOOM}
                onClick={() => adjustInlineZoom(-ZOOM_STEP)}
              >
                <ZoomOut aria-hidden="true" />
              </Button>
              <button
                type="button"
                title={t("重置缩放")}
                aria-label={t("重置缩放")}
                onClick={() => setZoom(1)}
                className="min-w-10 rounded px-1 py-0.5 text-center text-[11px] tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {`${Math.round(zoom * 100)}%`}
              </button>
              <Button
                variant="ghost"
                size="icon-xs"
                title={t("放大")}
                aria-label={t("放大")}
                disabled={zoom >= INLINE_MAX_ZOOM}
                onClick={() => adjustInlineZoom(ZOOM_STEP)}
              >
                <ZoomIn aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                title={t("全屏查看图表")}
                aria-label={t("全屏查看图表")}
                onClick={openFullscreen}
              >
                <Maximize2 aria-hidden="true" />
              </Button>
              <span className="mx-1 h-3.5 w-px bg-border/80" aria-hidden="true" />
            </>
          ) : null}
          <MarkdownCopyButton getText={() => code} />
        </div>
      </div>
      {isIncomplete ? (
        <pre className="overflow-x-auto font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {code}
        </pre>
      ) : state.status === "ready" ? (
        <div
          ref={inlineViewportRef}
          className={`overflow-auto rounded-lg border border-border/50 bg-background p-3 ${zoom !== 1 ? "max-h-[30rem]" : ""}`}
        >
          <div
            role="img"
            aria-label={t("Mermaid 图表")}
            style={scaledInlineWidth ? { width: scaledInlineWidth } : undefined}
            className={
              scaledInlineWidth
                ? "mx-auto [&_svg]:h-auto [&_svg]:w-full [&_svg]:!max-w-none"
                : "[&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
            }
            dangerouslySetInnerHTML={{ __html: state.svg }}
          />
        </div>
      ) : state.status === "loading" ? (
        <div
          data-response-quote-excluded
          role="status"
          className="flex min-h-24 items-center justify-center gap-2 text-xs text-muted-foreground"
        >
          <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
          {t("正在绘制图表")}
        </div>
      ) : (
        <div data-response-quote-excluded className="flex items-center justify-between gap-3">
          <p role="status" className="text-xs text-muted-foreground">
            {t("图表暂时无法显示，可查看源码或重试。")}
          </p>
          <Button variant="ghost" size="xs" onClick={() => setAttempt((value) => value + 1)}>
            <RotateCcw aria-hidden="true" />
            {t("重新尝试")}
          </Button>
        </div>
      )}
      {!isIncomplete ? (
        <details className="mt-2" open={state.status === "error"}>
          <summary
            data-response-quote-excluded
            className="w-fit cursor-pointer text-xs text-muted-foreground select-none"
          >
            {t("查看图表源码")}
          </summary>
          <MarkdownCodeBlock>{code}</MarkdownCodeBlock>
        </details>
      ) : null}

      {ready ? (
        <Dialog.Root open={expanded} onOpenChange={setExpanded}>
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0" />
            <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex h-[min(88vh,56rem)] w-[min(94vw,80rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl outline-none">
              <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-4">
                <Dialog.Title className="text-xs font-medium text-foreground">
                  {t("Mermaid 图表")}
                </Dialog.Title>
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    title={t("缩小")}
                    aria-label={t("缩小")}
                    disabled={modalZoom <= MODAL_MIN_ZOOM}
                    onClick={() =>
                      setModalZoom((current) =>
                        clampZoom(current - ZOOM_STEP, MODAL_MIN_ZOOM, MODAL_MAX_ZOOM),
                      )
                    }
                  >
                    <ZoomOut aria-hidden="true" />
                  </Button>
                  <button
                    type="button"
                    title={t("重置缩放")}
                    aria-label={t("重置缩放")}
                    onClick={() => setModalZoom(1)}
                    className="min-w-11 rounded px-1.5 py-0.5 text-center text-xs tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {`${Math.round(modalZoom * 100)}%`}
                  </button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    title={t("放大")}
                    aria-label={t("放大")}
                    disabled={modalZoom >= MODAL_MAX_ZOOM}
                    onClick={() =>
                      setModalZoom((current) =>
                        clampZoom(current + ZOOM_STEP, MODAL_MIN_ZOOM, MODAL_MAX_ZOOM),
                      )
                    }
                  >
                    <ZoomIn aria-hidden="true" />
                  </Button>
                  <span className="mx-1 h-4 w-px bg-border/80" aria-hidden="true" />
                  <MarkdownCopyButton getText={() => code} />
                  <Dialog.Close
                    type="button"
                    title={t("关闭图表预览")}
                    aria-label={t("关闭图表预览")}
                    className="ml-1 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </Dialog.Close>
                </div>
              </div>
              <div
                ref={attachModalViewport}
                className="min-h-0 flex-1 overflow-auto bg-card p-6 dark:bg-background"
              >
                <div
                  role="img"
                  aria-label={t("Mermaid 图表")}
                  style={{ width: modalDiagramWidth }}
                  className="mx-auto [&_svg]:h-auto [&_svg]:w-full [&_svg]:!max-w-none"
                  dangerouslySetInnerHTML={{ __html: state.svg }}
                />
              </div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </div>
  );
}

/** 读取 Mermaid SVG 的固有宽度（优先 viewBox），用于全屏与缩放时维持清晰向量比例。 */
function parseSvgIntrinsicWidth(svg: string): number | null {
  const viewBox = /\bviewBox="([^"]+)"/i.exec(svg)?.[1]?.trim().split(/\s+/);
  const parsedViewBox = viewBox?.length === 4 ? Number(viewBox[2]) : NaN;
  if (Number.isFinite(parsedViewBox) && parsedViewBox > 0) return parsedViewBox;
  const widthAttr = /<svg[^>]*\bwidth="([\d.]+)(?:px)?"/i.exec(svg);
  const parsedWidth = widthAttr?.[1] ? Number(widthAttr[1]) : NaN;
  return Number.isFinite(parsedWidth) && parsedWidth > 0 ? parsedWidth : null;
}

function clampZoom(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value * 100) / 100));
}
