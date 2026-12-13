import { useState } from "react";
import {
  defaultVideoOptions,
  videoModelAspectRatioSchema,
  videoOperationSchema,
  videoPixelSizeSchema,
  videoResolutionSchema,
  type VideoModelPreset,
  type VideoOptions,
} from "@meerkat/protocol";

import { t } from "@/lib/i18n";

const selectClassName =
  "h-9 min-w-0 rounded-md border bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:opacity-60";
const seconds = Array.from({ length: 30 }, (_, index) => index + 1);

/** 仅编辑 /videos 的模型能力。切换格式时保留本次表单中另一套输出选项。 */
export function VideoOptionsFields({
  options,
  disabled,
  onChange,
}: {
  readonly options: VideoOptions;
  readonly disabled: boolean;
  readonly onChange: (options: VideoOptions) => void;
}) {
  const [alternate, setAlternate] = useState<VideoOptions>();
  return (
    <fieldset className="space-y-4 text-sm" disabled={disabled}>
      <label className="grid gap-1.5">
        <span>{t("参数格式")}</span>
        <select
          className={selectClassName}
          value={options.format}
          onChange={(event) => {
            const format =
              event.target.value === "seconds-size" ? "seconds-size" : "duration-resolution";
            const next = alternate?.format === format ? alternate : defaultVideoOptions(format);
            setAlternate(options);
            onChange({ ...next, operations: options.operations });
          }}
        >
          <option value="seconds-size">{t("标准尺寸（seconds + size）")}</option>
          <option value="duration-resolution">
            {t("分辨率与画幅（duration + resolution + aspect_ratio）")}
          </option>
        </select>
        <span className="text-xs leading-5 text-muted-foreground">
          {t("两种格式均使用 /videos。请按上游文档选择参数和可用选项。")}
        </span>
      </label>
      <fieldset className="space-y-1.5">
        <legend>{t("模型能力")}</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {videoOperationSchema.options.map((operation) => {
            const checked = options.operations.includes(operation);
            return (
              <label key={operation} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={checked}
                  disabled={checked && options.operations.length === 1}
                  onChange={() =>
                    onChange({
                      ...options,
                      operations: checked
                        ? options.operations.filter((item) => item !== operation)
                        : [...options.operations, operation],
                    })
                  }
                />
                {t(operation === "text-to-video" ? "文生视频" : "PNG首帧")}
              </label>
            );
          })}
        </div>
      </fieldset>
      <VideoChoices
        label={t("时长（秒）")}
        values={seconds}
        selected={options.durations}
        initial={options.defaultDuration}
        onChange={(durations, defaultDuration) =>
          onChange({ ...options, durations, defaultDuration })
        }
      />
      {options.format === "seconds-size" ? (
        <>
          <VideoChoices
            label={t("输出尺寸")}
            values={videoPixelSizeSchema.options}
            selected={options.sizes}
            initial={options.defaultSize}
            onChange={(sizes, defaultSize) => onChange({ ...options, sizes, defaultSize })}
          />
          {options.operations.includes("first-frame-to-video") ? (
            <p className="text-xs text-muted-foreground">{t("首帧会自动适配所选输出尺寸。")}</p>
          ) : null}
        </>
      ) : (
        <>
          <VideoChoices
            label={t("分辨率")}
            values={videoResolutionSchema.options}
            selected={options.resolutions}
            initial={options.resolution}
            onChange={(resolutions, resolution) =>
              onChange({ ...options, resolutions, resolution })
            }
          />
          <VideoChoices
            label={t("画幅")}
            values={videoModelAspectRatioSchema.options}
            selected={options.aspectRatios}
            initial={options.defaultAspectRatio}
            onChange={(aspectRatios, defaultAspectRatio) =>
              onChange({ ...options, aspectRatios, defaultAspectRatio })
            }
          />
        </>
      )}
    </fieldset>
  );
}

/** 允许离散多选，保留至少一项。移除默认项后选取余下选项中的首项。 */
function VideoChoices<T extends string | number>({
  label,
  values,
  selected,
  initial,
  onChange,
}: {
  readonly label: string;
  readonly values: readonly T[];
  readonly selected: T[];
  readonly initial: T;
  readonly onChange: (selected: T[], initial: T) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">{label}</legend>
      <div className="flex items-center justify-between gap-3">
        <span>{label}</span>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          {t("默认")}
          <select
            className="h-7 rounded-md border bg-background px-2 text-foreground"
            aria-label={t("默认{option}", { option: label })}
            value={initial}
            onChange={(event) => {
              const next = selected.find((item) => String(item) === event.target.value);
              if (next !== undefined) onChange(selected, next);
            }}
          >
            {selected.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div
        className={
          typeof initial === "number" ? "grid grid-cols-10 gap-1" : "flex flex-wrap gap-1.5"
        }
      >
        {values.map((value) => {
          const checked = selected.includes(value);
          return (
            <button
              type="button"
              key={value}
              aria-pressed={checked}
              disabled={checked && selected.length === 1}
              className="min-h-7 rounded-md border px-1.5 text-xs tabular-nums hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              onClick={() => {
                const next = values.filter((item) =>
                  item === value ? !checked : selected.includes(item),
                );
                const nextDefault = next.includes(initial) ? initial : next[0];
                if (nextDefault !== undefined) onChange(next, nextDefault);
              }}
            >
              {value}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** MiniMax 原生端点仍由内置规格约束，允许接口模型 ID 是代理别名。 */
export function MiniMaxProfileFields({
  preset,
  presets,
  onChange,
  disabled,
}: {
  readonly preset: VideoModelPreset;
  readonly presets: readonly VideoModelPreset[];
  readonly disabled: boolean;
  readonly onChange: (profileId: string) => void;
}) {
  return (
    <>
      <label className="grid gap-1.5 text-sm">
        <span>{t("采用的模型规格")}</span>
        <select
          className={selectClassName}
          disabled={disabled}
          value={preset.modelId}
          onChange={(event) => onChange(event.target.value)}
        >
          {presets.map((candidate) => (
            <option key={candidate.modelId} value={candidate.modelId}>
              {candidate.name}
            </option>
          ))}
        </select>
        <span className="text-xs leading-5 text-muted-foreground">
          {t("请求的 model 参数使用上方 ID；所选规格决定能力和输出参数限制。")}
        </span>
      </label>
      <div className="space-y-1 rounded-md border px-3 py-2.5 text-sm">
        <p>
          {preset.operations
            .map((operation) => t(operation === "text-to-video" ? "文生视频" : "PNG首帧"))
            .join(" · ")}
        </p>
        <p>
          {preset.resolutions?.join(" / ") ?? preset.resolution} ·{" "}
          {t("时长 {min}–{max} 秒", {
            min: preset.durationSeconds.min,
            max: preset.durationSeconds.max,
          })}
        </p>
        <p>{preset.aspectRatios.join(" / ")}</p>
        {preset.firstFrame ? (
          <p className="text-xs text-muted-foreground">{t("首帧画幅由输入图决定。")}</p>
        ) : null}
      </div>
    </>
  );
}
