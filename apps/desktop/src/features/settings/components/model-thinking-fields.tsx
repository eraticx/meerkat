import { useEffect, useRef, useState } from "react";

import type {
  ModelEndpointType,
  ModelProviderModel,
  ModelThinkingMetadata,
  PiThinkingLevel,
} from "@meerkat/protocol";
import { piThinkingLevelSchema } from "@meerkat/protocol";
import { getModelThinkingMetadata } from "@/lib/api/model-providers";
import { t, useLocaleStore } from "@/lib/i18n";

const levelLabels: Record<PiThinkingLevel, string> = {
  off: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中等",
  high: "高",
  xhigh: "极高",
  max: "最大",
};

type ModelThinkingValues = ModelThinkingMetadata & Pick<ModelProviderModel, "defaultThinkingLevel">;

/**
 * Prefills available levels once per model and lets the user set a default from those levels.
 * @param props - Keyed model target, saved controls, model protocol and save/loading state.
 * @returns Form fields for the enabled levels, optional default and endpoint-specific mode.
 */
export function ModelThinkingFields({
  providerId,
  endpointType,
  modelId,
  saved,
  disabled,
  onLoadingChange,
}: {
  readonly providerId: string;
  readonly endpointType: ModelEndpointType;
  readonly modelId: string;
  readonly saved: ModelThinkingValues | undefined;
  readonly disabled: boolean;
  readonly onLoadingChange: (loading: boolean) => void;
}) {
  useLocaleStore((state) => state.locale);
  const [values, setValues] = useState<ModelThinkingValues>(saved ?? { thinkingLevels: [] });
  const [error, setError] = useState(false);
  const initialized = useRef(saved !== undefined);
  const { thinkingLevels, defaultThinkingLevel } = values;

  useEffect(() => {
    if (initialized.current || !modelId.trim()) {
      onLoadingChange(false);
      return;
    }
    const controller = new AbortController();
    onLoadingChange(true);
    setError(false);
    const timer = window.setTimeout(() => {
      void getModelThinkingMetadata(providerId, modelId.trim(), endpointType, controller.signal)
        .then((metadata) => {
          if (!controller.signal.aborted && !initialized.current) {
            initialized.current = true;
            setValues(metadata);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            onLoadingChange(false);
          }
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [modelId, providerId, endpointType, onLoadingChange]);

  const toggle = (level: PiThinkingLevel, checked: boolean) => {
    initialized.current = true;
    setValues((current) => ({
      ...current,
      thinkingLevels: piThinkingLevelSchema.options.filter((candidate) =>
        candidate === level ? checked : current.thinkingLevels.includes(candidate),
      ),
      defaultThinkingLevel:
        !checked && level === current.defaultThinkingLevel
          ? undefined
          : current.defaultThinkingLevel,
    }));
  };

  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="text-sm">{t("可用思考等级")}</legend>
      {error ? (
        <p className="text-xs text-destructive">{t("无法读取可用思考等级，请手动选择。")}</p>
      ) : null}
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {piThinkingLevelSchema.options.map((level) => (
          <label key={level} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={thinkingLevels.includes(level)}
              disabled={disabled}
              onChange={(event) => toggle(level, event.currentTarget.checked)}
              className="size-4"
            />
            {t(levelLabels[level])}
          </label>
        ))}
      </div>
      {thinkingLevels.map((level) => (
        <input key={level} type="hidden" name="thinkingLevels" value={level} />
      ))}
      <label className="mt-4 grid gap-1.5 text-sm">
        <span>{t("默认思考等级")}</span>
        <select
          name="defaultThinkingLevel"
          value={defaultThinkingLevel ?? ""}
          disabled={thinkingLevels.length === 0}
          className="h-9 w-full rounded-md border bg-background px-3 text-sm disabled:opacity-60"
          onChange={(event) => {
            initialized.current = true;
            const value = event.currentTarget.value;
            setValues((current) => ({
              ...current,
              defaultThinkingLevel: current.thinkingLevels.find((level) => level === value),
            }));
          }}
        >
          <option value="">{t("使用应用默认值")}</option>
          {thinkingLevels.map((level) => (
            <option key={level} value={level}>
              {t(levelLabels[level])}
            </option>
          ))}
        </select>
      </label>
      {endpointType === "anthropic" ? (
        <label className="grid gap-1.5 text-sm">
          <span>{t("思考模式")}</span>
          <select
            name="thinkingMode"
            value={values.thinkingMode ?? ""}
            required={thinkingLevels.some((level) => level !== "off")}
            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            onChange={(event) => {
              initialized.current = true;
              const mode = event.currentTarget.value;
              setValues((current) => ({
                ...current,
                thinkingMode: mode === "adaptive" || mode === "budget" ? mode : undefined,
              }));
            }}
          >
            <option value="">{t("请选择思考模式")}</option>
            <option value="adaptive">{t("自适应思考")}</option>
            <option value="budget">{t("预算思考")}</option>
          </select>
        </label>
      ) : null}
    </fieldset>
  );
}
