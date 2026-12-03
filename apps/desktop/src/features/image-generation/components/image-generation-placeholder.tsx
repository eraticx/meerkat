import { LoaderCircle, Sparkles } from "lucide-react";
import type { ImageRequest } from "@meerkat/protocol";

import { t } from "@/lib/i18n";

/** 生成占位按请求比例保留位置；缺省用方形布局，状态仅反映真实等待与执行，不估算完成百分比。 */
export function ImageGenerationPlaceholder({
  aspectRatio,
  started,
  index,
  count,
  elapsed,
}: {
  readonly aspectRatio: ImageRequest["aspectRatio"];
  readonly started: boolean;
  readonly index: number;
  readonly count: number;
  readonly elapsed: number;
}) {
  return (
    <div
      role="status"
      className="relative isolate flex w-full flex-col items-center justify-center gap-4 overflow-hidden rounded-3xl border border-border/50 bg-muted/20"
      style={{ aspectRatio: aspectRatio?.replace(":", "/") ?? "1 / 1" }}
    >
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 bg-linear-to-br from-muted/60 via-background to-muted/40 motion-safe:animate-pulse"
      />
      <div className="flex size-16 items-center justify-center rounded-2xl border border-border/50 bg-background/70 text-primary shadow-xs">
        {started ? (
          <LoaderCircle aria-hidden="true" className="size-7 motion-safe:animate-spin" />
        ) : (
          <Sparkles aria-hidden="true" className="size-7 motion-safe:animate-pulse" />
        )}
      </div>
      <div className="space-y-2 px-4 text-center">
        <p className="text-sm font-medium">{started ? t("正在生成图片") : t("等待生成图片")}</p>
        <p className="text-xs text-muted-foreground">
          {count > 1 ? `${index} / ${count} · ` : ""}
          {t("已等待 {seconds} 秒", { seconds: elapsed })}
        </p>
        <p className="text-xs text-muted-foreground/70">{t("完成后，图片会显示在这里")}</p>
      </div>
    </div>
  );
}
