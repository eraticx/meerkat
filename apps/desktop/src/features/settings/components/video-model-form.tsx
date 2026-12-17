import { useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";

import {
  MAX_VIDEO_DURATION_CHOICES,
  MAX_VIDEO_DURATION_SECONDS,
  MAX_VIDEO_SIZE_CHOICES,
  videoOperationSchema,
  videoPixelSizeSchema,
  type VideoModelPreset,
  type VideoOptions,
} from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

const selectClassName =
  "h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:opacity-60";
const inputClassName =
  "h-7 rounded-md border bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20";

/** 解析手动输入的秒数，只接受 1 到上限之间的整数。 */
function parseDuration(input: string): number | null {
  const text = input.trim();
  if (!/^\d+$/u.test(text)) return null;
  const value = Number(text);
  return value >= 1 && value <= MAX_VIDEO_DURATION_SECONDS ? value : null;
}

/** 宽高分别填写，按协议格式拼成 WIDTHxHEIGHT。 */
function parseSize(width: string, height: string): string | null {
  const size = `${width.trim()}x${height.trim()}`;
  return videoPixelSizeSchema.safeParse(size).success ? size : null;
}

/** 回车只确认当前输入，不提交外层模型表单。 */
function confirmOnEnter(add: () => void) {
  return (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    add();
  };
}

/** 编辑 OpenAI Videos 的操作、时长和像素尺寸；时长和尺寸均手动添加。 */
export function VideoOptionsFields({
  options,
  disabled,
  onChange,
}: {
  readonly options: VideoOptions;
  readonly disabled: boolean;
  readonly onChange: (options: VideoOptions) => void;
}) {
  return (
    <fieldset className="space-y-4 text-sm" disabled={disabled}>
      <p className="text-xs text-muted-foreground">{t("标准尺寸（seconds + size）")}</p>
      <p className="text-xs text-muted-foreground">
        {t("手动添加时长和尺寸，是否可用取决于服务商。")}
      </p>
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
      <DurationChoices options={options} onChange={onChange} />
      <SizeChoices options={options} onChange={onChange} />
      {options.operations.includes("first-frame-to-video") ? (
        <p className="text-xs text-muted-foreground">{t("首帧会自动适配所选输出尺寸。")}</p>
      ) : null}
    </fieldset>
  );
}

/** 时长：列出已添加的秒数，可删除或设为默认，并可继续手动添加。 */
function DurationChoices({
  options,
  onChange,
}: {
  readonly options: VideoOptions;
  readonly onChange: (options: VideoOptions) => void;
}) {
  const [draft, setDraft] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const label = t("时长（秒）");
  const durations = [...options.durations].sort((left, right) => left - right);

  const add = () => {
    const value = parseDuration(draft);
    if (value === null)
      setHint(t("请输入 1–{max} 的整数秒。", { max: MAX_VIDEO_DURATION_SECONDS }));
    else if (durations.includes(value)) setHint(t("该选项已在列表中。"));
    else if (durations.length >= MAX_VIDEO_DURATION_CHOICES)
      setHint(t("最多可配置 {max} 个选项。", { max: MAX_VIDEO_DURATION_CHOICES }));
    else {
      setHint(null);
      setDraft("");
      onChange({
        ...options,
        durations: [...durations, value].sort((left, right) => left - right),
      });
    }
  };

  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">{label}</legend>
      <div className="flex items-center justify-between gap-3">
        <span>{label}</span>
        <DefaultSelect
          label={label}
          values={durations}
          value={options.defaultDuration}
          onChange={(defaultDuration) => onChange({ ...options, durations, defaultDuration })}
        />
      </div>
      <ChoiceChips
        label={label}
        values={durations}
        initial={options.defaultDuration}
        onChange={(next, defaultDuration) =>
          onChange({ ...options, durations: next, defaultDuration })
        }
      />
      <div className="flex items-center gap-2">
        <input
          className={`${inputClassName} w-32`}
          value={draft}
          inputMode="numeric"
          placeholder={t("秒数")}
          aria-label={t("添加{option}", { option: label })}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            setHint(null);
          }}
          onKeyDown={confirmOnEnter(add)}
        />
        <Button type="button" size="sm" variant="outline" onClick={add}>
          {t("添加")}
        </Button>
      </div>
      {hint ? <p className="text-xs text-destructive">{hint}</p> : null}
    </fieldset>
  );
}

/** 输出尺寸：宽高分别填写后确认，列出已添加的尺寸，可删除或设为默认。 */
function SizeChoices({
  options,
  onChange,
}: {
  readonly options: VideoOptions;
  readonly onChange: (options: VideoOptions) => void;
}) {
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const label = t("输出尺寸");

  const add = () => {
    const size = parseSize(width, height);
    if (size === null) setHint(t("宽高各须为 100–9999 的整数。"));
    else if (options.sizes.includes(size)) setHint(t("该选项已在列表中。"));
    else if (options.sizes.length >= MAX_VIDEO_SIZE_CHOICES)
      setHint(t("最多可配置 {max} 个选项。", { max: MAX_VIDEO_SIZE_CHOICES }));
    else {
      setHint(null);
      setWidth("");
      setHeight("");
      onChange({ ...options, sizes: [...options.sizes, size] });
    }
  };

  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">{label}</legend>
      <div className="flex items-center justify-between gap-3">
        <span>{label}</span>
        <DefaultSelect
          label={label}
          values={options.sizes}
          value={options.defaultSize}
          onChange={(defaultSize) => onChange({ ...options, defaultSize })}
        />
      </div>
      <ChoiceChips
        label={label}
        values={options.sizes}
        initial={options.defaultSize}
        onChange={(sizes, defaultSize) => onChange({ ...options, sizes, defaultSize })}
      />
      <div className="flex items-center gap-2">
        <input
          className={`${inputClassName} w-24`}
          value={width}
          inputMode="numeric"
          placeholder={t("宽度")}
          aria-label={t("宽度")}
          onChange={(event) => {
            setWidth(event.currentTarget.value);
            setHint(null);
          }}
          onKeyDown={confirmOnEnter(add)}
        />
        <span aria-hidden="true" className="text-xs text-muted-foreground">
          x
        </span>
        <input
          className={`${inputClassName} w-24`}
          value={height}
          inputMode="numeric"
          placeholder={t("高度")}
          aria-label={t("高度")}
          onChange={(event) => {
            setHeight(event.currentTarget.value);
            setHint(null);
          }}
          onKeyDown={confirmOnEnter(add)}
        />
        <Button type="button" size="sm" variant="outline" onClick={add}>
          {t("添加")}
        </Button>
      </div>
      {hint ? <p className="text-xs text-destructive">{hint}</p> : null}
    </fieldset>
  );
}

/** 默认值下拉，只列出已添加的选项。 */
function DefaultSelect<T extends string | number>({
  label,
  values,
  value,
  onChange,
}: {
  readonly label: string;
  readonly values: readonly T[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      {t("默认")}
      <select
        className="h-7 rounded-md border bg-background px-2 text-foreground"
        aria-label={t("默认{option}", { option: label })}
        value={value}
        onChange={(event) => {
          const next = values.find((item) => String(item) === event.target.value);
          if (next !== undefined) onChange(next);
        }}
      >
        {values.map((item) => (
          <option key={String(item)} value={item}>
            {item}
          </option>
        ))}
      </select>
    </label>
  );
}

/** 已添加的选项；删除默认项后改用剩余首项，并始终保留至少一项。 */
function ChoiceChips<T extends string | number>({
  label,
  values,
  initial,
  onChange,
}: {
  readonly label: string;
  readonly values: readonly T[];
  readonly initial: T;
  readonly onChange: (values: T[], initial: T) => void;
}) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {values.map((value) => (
        <li
          key={String(value)}
          className="inline-flex min-h-7 items-center gap-1 rounded-md border px-1.5 text-xs tabular-nums"
        >
          {value}
          <button
            type="button"
            className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
            aria-label={t("删除{option} {value}", { option: label, value })}
            disabled={values.length === 1}
            onClick={() => {
              const next = values.filter((item) => item !== value);
              const nextDefault = next.includes(initial) ? initial : next[0];
              if (nextDefault !== undefined) onChange(next, nextDefault);
            }}
          >
            <X aria-hidden="true" className="size-3" />
          </button>
        </li>
      ))}
    </ul>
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
