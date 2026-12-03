import { useState, type FormEvent } from "react";
import { LoaderCircle } from "lucide-react";

import type { ModelProviderModel, VideoModelPreset } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";

import type { ModelFormValues } from "./model-form";

const fieldClassName =
  "h-9 w-full rounded-md border bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:opacity-60";

interface VideoModelFormProps {
  readonly model: Pick<ModelProviderModel, "modelId" | "videoProfileId" | "enabled"> | null;
  readonly initialModelId?: string | undefined;
  readonly presets: readonly VideoModelPreset[];
  readonly isSaving: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (values: ModelFormValues) => void;
}

/** 编辑发送给服务商的模型 ID，并展示所用的内置规格。 */
export function VideoModelForm({
  model,
  initialModelId,
  presets,
  isSaving,
  onCancel,
  onSubmit,
}: VideoModelFormProps) {
  useLocaleStore((state) => state.locale);
  const initialId = model?.modelId ?? initialModelId ?? presets[0]?.modelId ?? "";
  const [inputId, setInputId] = useState(initialId);
  const [profileId, setProfileId] = useState(
    model?.videoProfileId ??
      presets.find((preset) => preset.modelId === initialId)?.modelId ??
      presets[0]?.modelId ??
      "",
  );
  const modelId = inputId.trim();
  const preset = presets.find((candidate) => candidate.modelId === profileId);
  if (!preset) return null;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving || !modelId) return;
    onSubmit({
      source: "custom",
      modelId,
      videoProfileId: modelId === preset.modelId ? null : preset.modelId,
      enabled: new FormData(event.currentTarget).get("enabled") === "on",
    });
  };
  return (
    <form className="mt-4 space-y-4" onSubmit={submit}>
      <label className="grid gap-2 text-sm">
        <span>{t("接口模型 ID")}</span>
        <input
          name="modelId"
          value={inputId}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setInputId(value);
            const matching = presets.find((item) => item.modelId === value.trim());
            if (matching) setProfileId(matching.modelId);
          }}
          required
          maxLength={200}
          disabled={isSaving}
          autoComplete="off"
          spellCheck={false}
          className={fieldClassName}
        />
        <span className="text-xs leading-5 text-muted-foreground">
          {t("该 ID 将作为请求中的 model 参数发送，可使用服务商配置的别名。")}
        </span>
      </label>
      {presets.length > 1 ? (
        <label className="grid gap-2 text-sm">
          <span>{t("采用的模型规格")}</span>
          <select
            value={profileId}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (!modelId || modelId === preset.modelId) setInputId(next);
              setProfileId(next);
            }}
            disabled={isSaving}
            className={fieldClassName}
          >
            {presets.map((candidate) => (
              <option key={candidate.modelId} value={candidate.modelId}>
                {candidate.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="space-y-1 rounded-md border px-3 py-2.5 text-sm">
        <p className="font-medium" data-locale-skip>
          {preset.name}
        </p>
        <p className="text-xs text-muted-foreground" data-locale-skip>
          {preset.modelId}
        </p>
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
      <label className="flex items-center gap-2 text-sm">
        <input
          name="enabled"
          type="checkbox"
          disabled={isSaving}
          defaultChecked={model?.enabled ?? true}
          className="size-4"
        />
        <span>{t("启用模型")}</span>
      </label>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={isSaving} onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button type="submit" disabled={isSaving || !modelId}>
          {isSaving ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : null}
          {t("保存模型")}
        </Button>
      </div>
    </form>
  );
}
