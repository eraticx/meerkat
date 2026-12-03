import { useEffect, useRef, useState } from "react";
import type { ImageModelCapability, ImageRequest } from "@meerkat/protocol";

/** 进入修改模式时保存的输出设置，取消修改后恢复同一草稿。 */
export interface ImageOutputDraft {
  readonly count: number;
  readonly stylePreset: ImageRequest["stylePreset"];
  readonly aspectRatio: ImageRequest["aspectRatio"];
  readonly resolution: ImageRequest["resolution"];
  readonly lastAspectRatio: NonNullable<ImageRequest["aspectRatio"]>;
}

/**
 * 管理图片输出草稿和模型能力约束，不负责附件或请求提交。
 * @param model - 当前模型能力，决定可选比例、分辨率与数量上限。
 * @param locked - 提交中或状态未知时禁止用户改动；导航重置和草稿恢复由调用方控制。
 * @returns 共享控件状态，以及模型切换归一化、草稿保存恢复和重置操作。
 */
export function useImageOutputSettings(model: ImageModelCapability | undefined, locked: boolean) {
  const [count, setCountValue] = useState(1);
  const [stylePreset, setStylePresetValue] = useState<ImageRequest["stylePreset"]>();
  const [aspectRatio, setAspectRatioValue] = useState<ImageRequest["aspectRatio"]>();
  const [resolution, setResolutionValue] = useState<ImageRequest["resolution"]>();
  const lastAspectRatio = useRef<NonNullable<ImageRequest["aspectRatio"]>>("1:1");

  /** 切换模型或刷新目录时清除不受支持的规格，保留仍然有效的选择。 */
  const normalizeOutputSettings = (next: ImageModelCapability | undefined) => {
    setCountValue((value) => Math.min(value, next?.maxCount ?? 4));
    setAspectRatioValue((value) =>
      value && !next?.aspectRatios.includes(value) ? undefined : value,
    );
    setResolutionValue((value) =>
      value && !next?.resolutions.includes(value) ? undefined : value,
    );
    if (!next?.aspectRatios.includes(lastAspectRatio.current))
      lastAspectRatio.current = next?.aspectRatios[0] ?? "1:1";
  };
  useEffect(() => {
    if (!locked && model) normalizeOutputSettings(model);
  }, [model, locked]);

  const setAspectRatio = (value: ImageRequest["aspectRatio"]) => {
    if (locked || (value && !model?.aspectRatios.includes(value))) return;
    if (value) lastAspectRatio.current = value;
    setAspectRatioValue(value);
  };
  return {
    count,
    stylePreset,
    aspectRatio,
    resolution,
    setCount: (value: number) => {
      if (!locked) setCountValue(Math.max(1, Math.min(value, model?.maxCount ?? 4)));
    },
    setStylePreset: (value: ImageRequest["stylePreset"]) => {
      if (!locked) setStylePresetValue(value);
    },
    setAspectRatio,
    setAspectRatioEnabled: (enabled: boolean) =>
      setAspectRatio(enabled ? lastAspectRatio.current : undefined),
    setResolution: (value: ImageRequest["resolution"]) => {
      if (!locked && (!value || model?.resolutions.includes(value))) setResolutionValue(value);
    },
    normalizeOutputSettings,
    captureOutputSettings: (): ImageOutputDraft => ({
      count,
      stylePreset,
      aspectRatio,
      resolution,
      lastAspectRatio: lastAspectRatio.current,
    }),
    restoreOutputSettings: (draft: ImageOutputDraft) => {
      setCountValue(draft.count);
      setStylePresetValue(draft.stylePreset);
      setAspectRatioValue(draft.aspectRatio);
      setResolutionValue(draft.resolution);
      lastAspectRatio.current = draft.lastAspectRatio;
    },
    resetOutputSettings: () => {
      setCountValue(1);
      setStylePresetValue(undefined);
      setAspectRatioValue(undefined);
      setResolutionValue(undefined);
      lastAspectRatio.current = "1:1";
    },
  };
}
