import { Menu } from "@base-ui/react/menu";
import {
  resolveCanvasImageSize,
  type CanvasImageGeneration,
  type CanvasImageModel,
  type CanvasImageParameters as ImageOutputParameters,
} from "@meerkat/protocol";
import { Check, ChevronDown, ImageIcon } from "lucide-react";
import { useState } from "react";

import { imageQualityLabels } from "@/lib/model-endpoints";

/** 按模型展示像素尺寸或比例和分辨率，并独立选择支持的渲染清晰度。 */
export function CanvasImageParameters({
  generation,
  models,
  selected,
  disabled,
  onChange,
}: {
  readonly generation: CanvasImageGeneration;
  readonly models: readonly CanvasImageModel[];
  readonly selected: CanvasImageModel | undefined;
  readonly disabled: boolean;
  readonly onChange: (generation: CanvasImageGeneration) => void;
}) {
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const configuration = generation.actions["generate-image"];
  const customSize = configuration.parameters.customSize?.trim() ?? "";
  const modelParameters = selected?.parameters;
  const sizes = modelParameters?.sizes ?? [];
  const qualities = modelParameters?.qualities ?? [];
  const outputSize = resolveCanvasImageSize(configuration.parameters, modelParameters);
  const invalidSize = Boolean(selected && outputSize.issue);
  const sizeValue = outputSize.size ?? customSize;
  const modelLabel =
    selected?.modelName ??
    (configuration.model.providerId || configuration.model.modelConfigId
      ? "原模型已不可用"
      : "选择图片模型");
  const update = (
    change: (configuration: CanvasImageGeneration["actions"]["generate-image"]) => void,
  ) => {
    const next = structuredClone(generation);
    change(next.actions["generate-image"]);
    onChange(next);
  };
  const parameter = <Key extends "aspectRatio" | "resolution" | "quality">(
    key: Key,
    label: string,
    supported: readonly NonNullable<ImageOutputParameters[Key]>[],
    formatOption: (value: NonNullable<ImageOutputParameters[Key]>) => string = (value) => value,
  ) => {
    const current = configuration.parameters[key];
    const incompatible = current !== undefined && !supported.some((value) => value === current);
    const defaultValue = modelParameters?.defaults[key];
    const listedDefault = key === "quality" && supported.some((value) => value === defaultValue);
    return (
      <label className="min-w-0 space-y-1">
        <span className="block px-1 text-[10px] text-muted-foreground">{label}</span>
        <select
          aria-label={`图片${label}`}
          aria-invalid={Boolean(selected && incompatible) || undefined}
          className="h-8 w-24 min-w-0 truncate rounded-lg border border-transparent bg-muted/40 px-2 text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 aria-invalid:border-destructive/50"
          disabled={disabled || !selected || (!supported.length && !incompatible)}
          title={
            !selected ? "请先选择图片模型" : !supported.length ? "当前模型仅使用默认规格" : label
          }
          value={current ?? (listedDefault ? defaultValue : "")}
          onChange={(event) => {
            const value = supported.find((option) => option === event.currentTarget.value);
            update((draft) => {
              draft.parameters[key] = listedDefault && value === defaultValue ? undefined : value;
            });
          }}
        >
          {listedDefault ? null : (
            <option value="">{defaultValue ? `默认（${defaultValue}）` : "模型默认"}</option>
          )}
          {current && incompatible ? (
            <option value={current} disabled>
              {formatOption(current)}
              {selected ? "（不兼容）" : "（待选择模型）"}
            </option>
          ) : null}
          {supported.map((value) => (
            <option key={value} value={value}>
              {formatOption(value)}
            </option>
          ))}
        </select>
      </label>
    );
  };
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-end gap-1.5">
      <div className="min-w-0 flex-1 basis-32 space-y-1">
        <span className="block px-1 text-[10px] text-muted-foreground">图片模型</span>
        <Menu.Root
          modal={false}
          disabled={disabled}
          open={modelMenuOpen && !disabled}
          onOpenChange={setModelMenuOpen}
        >
          <Menu.Trigger
            type="button"
            disabled={disabled}
            aria-label={`图片模型：${modelLabel}`}
            title={selected ? `${selected.providerName} · ${selected.modelName}` : modelLabel}
            className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg bg-muted/40 px-2 text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 data-popup-open:bg-muted"
          >
            <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-left">{modelLabel}</span>
            <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner
              side="top"
              align="start"
              sideOffset={8}
              collisionPadding={8}
              className="z-50"
            >
              <Menu.Popup
                aria-label="选择图片模型"
                className="nodrag nopan nowheel max-h-[min(20rem,var(--available-height))] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none"
              >
                {models.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-muted-foreground">
                    暂无已启用的图片模型，请先在设置中配置。
                  </p>
                ) : null}
                {models.map((model) => (
                  <Menu.Item
                    key={`${model.providerId}:${model.modelConfigId}`}
                    label={`${model.modelName} ${model.providerName}`}
                    aria-current={model === selected || undefined}
                    className="flex cursor-default items-center gap-2 rounded-lg px-2 py-2 text-xs outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                    onClick={() =>
                      update((draft) => {
                        draft.model = {
                          providerId: model.providerId,
                          modelConfigId: model.modelConfigId,
                        };
                      })
                    }
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{model.modelName}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">
                        {model.providerName}
                      </span>
                    </span>
                    {model === selected ? <Check className="size-3.5 shrink-0" /> : null}
                  </Menu.Item>
                ))}
                <Menu.Separator className="my-1 h-px bg-border" />
                <Menu.Item
                  className="rounded-lg px-2 py-2 text-xs text-muted-foreground outline-none data-highlighted:bg-accent"
                  onClick={() =>
                    update((draft) => {
                      draft.model = { providerId: null, modelConfigId: null };
                    })
                  }
                >
                  取消模型选择
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
      {sizes.length || customSize ? (
        <label className="min-w-0 space-y-1">
          <span className="block px-1 text-[10px] text-muted-foreground">像素尺寸</span>
          <select
            aria-invalid={invalidSize || undefined}
            className="h-8 w-32 min-w-0 truncate rounded-lg border border-transparent bg-muted/40 px-2 text-xs outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 aria-invalid:border-destructive/50"
            disabled={disabled || !selected}
            title={
              selected ? (outputSize.issue ?? sizeValue.replace("x", "×")) : "请先选择图片模型"
            }
            value={sizeValue}
            onChange={(event) =>
              update((draft) => {
                draft.parameters.customSize = event.currentTarget.value || undefined;
              })
            }
          >
            {!sizes.length ? <option value="">清除原尺寸</option> : null}
            {customSize && outputSize.issue ? (
              <option value={customSize} disabled>
                {customSize}
                {selected ? "（不兼容）" : "（待选择模型）"}
              </option>
            ) : null}
            {sizes.map((size) => (
              <option key={size} value={size}>
                {size.replace("x", "×")}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          {parameter("aspectRatio", "比例", modelParameters?.aspectRatios ?? [])}
          {parameter("resolution", "分辨率", modelParameters?.resolutions ?? [])}
        </>
      )}
      {qualities.length || configuration.parameters.quality
        ? parameter("quality", "清晰度", qualities, (quality) => imageQualityLabels[quality])
        : null}
    </div>
  );
}
