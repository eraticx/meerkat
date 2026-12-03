import { useId } from "react";
import {
  CheckCircle2,
  CloudUpload,
  Diamond,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
} from "lucide-react";

import type { ImageCreation } from "@/features/image-generation/hooks/use-image-creation";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ImageResolutionControl } from "./image-resolution-control";
import {
  IMAGE_INSPIRATION_PACKS,
  IMAGE_STYLE_LABELS,
  IMAGE_STYLE_PRESETS,
} from "./image-creation-presets";

interface ImageCreationSidebarProps {
  readonly creation: ImageCreation;
  /** 提交中或提交状态未确认时，冻结所有可修改草稿的操作。 */
  readonly disabled: boolean;
  readonly onAddInspiration: (text: string) => void;
  /** 抽屉提供关闭入口，固定侧栏不传入此回调。 */
  readonly onClose?: () => void;
}

const ASPECT_RATIOS = [
  { ratio: "16:9", usage: "电脑桌面", shape: "h-4 w-7" },
  { ratio: "1:1", usage: "社交头像", shape: "size-5" },
  { ratio: "9:16", usage: "手机壁纸", shape: "h-7 w-4" },
  { ratio: "3:4", usage: "人像竖图", shape: "h-6 w-4" },
  { ratio: "4:3", usage: "横向摄影", shape: "h-4 w-6" },
  { ratio: "2:3", usage: "书籍封面", shape: "h-6 w-4" },
  { ratio: "3:2", usage: "相机横图", shape: "h-4 w-6" },
  { ratio: "21:9", usage: "超宽壁纸", shape: "h-3 w-7" },
] as const;
const COUNT_DESCRIPTIONS = ["推荐", "双图对比", "多构图", "灵感矩阵"] as const;

/** 图片更多设置共用同一份草稿；不可用参数仅展示说明，不提供提交入口。 */
export function ImageCreationSidebar({
  creation,
  disabled,
  onAddInspiration,
  onClose,
}: ImageCreationSidebarProps) {
  const hintId = useId();
  const selectedStyle = creation.stylePreset ? IMAGE_STYLE_LABELS[creation.stylePreset] : null;
  const maxCount = creation.selectedModel?.maxCount ?? 4;
  const ratioDisabled = disabled || !creation.selectedModel;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b px-5 py-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <SlidersHorizontal aria-hidden="true" className="size-4 text-muted-foreground" />
          {t("更多设置")}
        </h2>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={disabled}
            aria-label={t("恢复图片默认设置")}
            onClick={creation.resetSettings}
            className="rounded text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            恢复默认
          </button>
          {onClose ? (
            <button
              type="button"
              aria-label={t("关闭更多设置")}
              onClick={onClose}
              className="rounded p-1 text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 py-5">
        <fieldset disabled={disabled}>
          <legend className="mb-3 flex w-full flex-wrap items-baseline justify-between gap-1">
            <span className="text-sm font-semibold">
              一键预设风格{" "}
              <span className="text-xs font-normal text-muted-foreground">（点选即套用）</span>
            </span>
            <span aria-live="polite" className="text-xs font-medium">
              {selectedStyle ? `${selectedStyle} · 已选` : "未指定"}
            </span>
          </legend>
          <div className="grid grid-cols-2 gap-2.5">
            {IMAGE_STYLE_PRESETS.map((style) => {
              const selected = creation.stylePreset === style.id;
              return (
                <button
                  key={style.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => creation.setStylePreset(selected ? undefined : style.id)}
                  className={cn(
                    "relative flex min-h-32 flex-col items-start rounded-2xl border-2 p-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
                    selected
                      ? "border-foreground bg-muted/60"
                      : "border-border/60 bg-card hover:border-foreground/30 hover:bg-muted/30",
                  )}
                >
                  <span aria-hidden="true" className="mb-2 text-xl leading-none">
                    {style.icon}
                  </span>
                  {selected ? (
                    <CheckCircle2 aria-hidden="true" className="absolute right-3 top-3 size-4" />
                  ) : null}
                  <span className="text-sm font-semibold">{IMAGE_STYLE_LABELS[style.id]}</span>
                  <span className="mt-1 text-xs leading-5 text-muted-foreground">
                    {style.description}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset disabled={ratioDisabled} aria-describedby={`${hintId}-ratio`}>
          <legend className="mb-3 text-sm font-semibold">画面比例与用途</legend>
          <label className="mb-3 flex items-center justify-between gap-2 text-xs font-medium">
            使用比例设置
            <input
              type="checkbox"
              role="switch"
              checked={Boolean(creation.aspectRatio)}
              disabled={ratioDisabled}
              onChange={(event) => creation.setAspectRatioEnabled(event.target.checked)}
              className="size-4 accent-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            />
          </label>
          <div className="grid grid-cols-3 gap-2">
            {ASPECT_RATIOS.filter((aspect) =>
              creation.selectedModel?.aspectRatios.includes(aspect.ratio),
            ).map((aspect) => {
              const selected = creation.aspectRatio === aspect.ratio;
              return (
                <button
                  key={aspect.ratio}
                  type="button"
                  aria-pressed={selected}
                  disabled={ratioDisabled || !creation.aspectRatio}
                  onClick={() => creation.setAspectRatio(aspect.ratio)}
                  className={cn(
                    "flex min-h-24 flex-col items-center justify-center gap-1.5 rounded-xl border-2 bg-card p-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
                    selected
                      ? "border-foreground bg-muted/60"
                      : "border-border/60 text-muted-foreground hover:border-foreground/30 hover:bg-muted/30",
                  )}
                >
                  <span aria-hidden="true" className="flex h-7 items-center justify-center">
                    <span className={cn("rounded-sm border-2 border-current", aspect.shape)} />
                  </span>
                  <span className="text-sm font-semibold">{aspect.ratio}</span>
                  <span className="text-xs">{aspect.usage}</span>
                </button>
              );
            })}
          </div>
          <p aria-live="polite" className="mt-2 text-xs leading-5 text-muted-foreground">
            {creation.aspectRatio ? `已选择 ${creation.aspectRatio} 比例` : "使用服务商默认比例"}
          </p>
          <p id={`${hintId}-ratio`} className="mt-1 text-xs leading-5 text-muted-foreground">
            是否支持所选比例，请以服务商说明和返回提示为准。
          </p>
        </fieldset>

        {creation.selectedModel?.resolutions.length ? (
          <fieldset disabled={disabled}>
            <legend className="mb-3 text-sm font-semibold">{t("输出分辨率")}</legend>
            <ImageResolutionControl creation={creation} disabled={disabled} />
          </fieldset>
        ) : null}

        <fieldset disabled={disabled}>
          <legend className="mb-3 flex w-full items-center justify-between gap-2">
            <span className="text-sm font-semibold">
              生成数量{" "}
              <span className="text-xs font-normal text-muted-foreground">（默认 1 张）</span>
            </span>
            <span
              aria-live="polite"
              className="rounded-md bg-muted px-2 py-0.5 text-xs font-semibold"
            >
              {creation.count} 张
            </span>
          </legend>
          <div className="grid grid-cols-4 gap-2">
            {COUNT_DESCRIPTIONS.map((description, index) => {
              const count = index + 1;
              const selected = creation.count === count;
              return (
                <button
                  key={count}
                  type="button"
                  aria-pressed={selected}
                  aria-label={`生成 ${count} 张，${description}`}
                  disabled={disabled || count > maxCount}
                  onClick={() => creation.setCount(count)}
                  className={cn(
                    "flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl border-2 px-1 py-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
                    selected
                      ? "border-foreground bg-muted/60"
                      : "border-border/60 bg-card hover:border-foreground/30 hover:bg-muted/30",
                  )}
                >
                  <span className="text-sm font-semibold">{count} 张</span>
                  <span className="text-[10px] text-muted-foreground">{description}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset disabled aria-describedby={`${hintId}-quality`}>
          <legend className="mb-3 text-sm font-semibold">出图模式</legend>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            <button
              type="button"
              disabled
              className="flex h-9 cursor-not-allowed items-center justify-center gap-1.5 rounded-lg text-xs font-semibold text-muted-foreground opacity-60"
            >
              <Zap aria-hidden="true" className="size-4 text-amber-500" />
              闪电秒出
            </button>
            <button
              type="button"
              disabled
              className="flex h-9 cursor-not-allowed items-center justify-center gap-1.5 rounded-lg text-xs font-semibold text-muted-foreground opacity-60"
            >
              <Diamond aria-hidden="true" className="size-4" />
              高清大师
            </button>
          </div>
          <p id={`${hintId}-quality`} className="mt-2 text-xs leading-5 text-muted-foreground">
            当前模型使用默认质量
          </p>
        </fieldset>

        <fieldset disabled aria-describedby={`${hintId}-reference`}>
          <legend className="mb-3 flex w-full items-center justify-between gap-2">
            <span className="text-sm font-semibold">参考垫图（选填）</span>
            <span className="text-xs text-muted-foreground">按图模仿</span>
          </legend>
          <div
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "none";
            }}
            onDrop={(event) => event.preventDefault()}
          >
            <button
              type="button"
              disabled
              className="flex min-h-32 w-full cursor-not-allowed flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-muted/20 p-4 text-muted-foreground opacity-60"
            >
              <CloudUpload aria-hidden="true" className="size-6" />
              <span className="text-sm font-medium">拖入图片 或 点击上传</span>
              <span className="text-xs">参考画面配色与人物姿势</span>
            </button>
          </div>
          <p id={`${hintId}-reference`} className="mt-2 text-xs leading-5 text-muted-foreground">
            当前模型暂不支持参考图
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium">风格相似度：</span>
            <div className="flex flex-1 items-center justify-between gap-1">
              {["自由发挥", "均衡适中", "严谨贴合"].map((similarity) => (
                <button
                  key={similarity}
                  type="button"
                  disabled
                  className="cursor-not-allowed rounded-md px-1.5 py-1 opacity-60"
                >
                  {similarity}
                </button>
              ))}
            </div>
          </div>
        </fieldset>

        <fieldset disabled={disabled} className="border-t pt-5">
          <legend className="sr-only">新手灵感词包</legend>
          <h3 className="mb-3 flex flex-wrap items-center gap-1 text-sm font-semibold">
            <Sparkles aria-hidden="true" className="size-4 text-amber-500" />
            新手灵感词包
            <span className="text-xs font-normal text-muted-foreground">（点一下加到画面）</span>
          </h3>
          <div className="flex flex-wrap gap-2">
            {IMAGE_INSPIRATION_PACKS.map((pack) => (
              <button
                key={pack.text}
                type="button"
                disabled={disabled}
                onClick={() => onAddInspiration(pack.text)}
                className="flex items-center gap-1 rounded-lg bg-muted px-2.5 py-1.5 text-xs font-medium outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span aria-hidden="true">{pack.icon}</span>
                {pack.text}
              </button>
            ))}
          </div>
        </fieldset>
      </div>
    </div>
  );
}
