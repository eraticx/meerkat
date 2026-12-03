import { useEffect, useState, type FormEvent } from "react";
import { LoaderCircle } from "lucide-react";

import type {
  CreateModelProviderModelRequest,
  ListModelProviderModelCardsResponse,
  ModelProviderModel,
  ModelEndpointType,
  ModelProviderType,
  ImageProvider,
} from "@meerkat/protocol";
import {
  isChatModelEndpoint,
  modelProviderEndpointTypes,
  modelThinkingLevelsSchema,
  modelThinkingModeSchema,
} from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";
import { modelCapabilityOptions } from "@/lib/model-capabilities";
import { modelEndpointLabels } from "@/lib/model-endpoints";
import { listModelProviderModelCards } from "@/lib/api/model-providers";

import { ImageModelForm } from "./image-model-form";
import { ModelThinkingFields } from "./model-thinking-fields";
import {
  ModelParameterField,
  ModelParameterFields,
  readModelParameterValues,
} from "./model-parameter-fields";
import { VideoModelForm } from "./video-model-form";

const fieldClassName =
  "h-9 w-full rounded-md border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-60";

/** Validated model values collected by the shared model-ID form. */
export type ModelFormValues = CreateModelProviderModelRequest;

interface ModelFormProps {
  readonly model: ModelProviderModel | null;
  readonly catalog: ListModelProviderModelCardsResponse;
  readonly initialModelId: string | undefined;
  readonly providerId: string;
  readonly providerType: ModelProviderType;
  readonly imageProvider: ImageProvider | undefined;
  readonly hasApiKey: boolean;
  readonly isSaving: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (values: ModelFormValues) => void;
}

/**
 * 按目录类型显示媒体规格或协议字段。已绑定视频服务商的模型由 Backend 派生协议。
 * @param props - 提供商及图片服务商、已有模型、模型目录、凭证状态和保存回调。
 * @returns 模型配置表单；图片服务商仅展示，保存时保留内部端点契约。
 */
export function ModelForm(props: ModelFormProps) {
  if (props.catalog.modelType === "image")
    return <ImageModelForm {...props} catalog={props.catalog} />;
  if (props.catalog.modelType === "video" && props.catalog.videoModels.length)
    return <VideoModelForm {...props} presets={props.catalog.videoModels} />;
  return <EndpointModelForm {...props} />;
}

/** 文本和视频模型按端点展示配置；切换端点时保留通用字段和已输入的参数。 */
function EndpointModelForm({
  model,
  catalog,
  initialModelId,
  providerId,
  providerType,
  hasApiKey,
  isSaving,
  onCancel,
  onSubmit,
}: ModelFormProps) {
  useLocaleStore((state) => state.locale);
  const endpoints =
    providerType === "video"
      ? (["openai-videos"] as const)
      : modelProviderEndpointTypes[providerType];
  const initialEndpointType = model?.endpointType ?? endpoints[0];
  const [endpointType, setEndpointType] = useState<ModelEndpointType>(initialEndpointType);
  const [metadata, setMetadata] = useState({ endpointType: initialEndpointType, catalog });
  const [catalogError, setCatalogError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [modelId, setModelId] = useState(model?.modelId ?? initialModelId ?? "");
  const [isPrefilling, setIsPrefilling] = useState(!model);
  const isChatModel = isChatModelEndpoint(endpointType);
  const activeCatalog = metadata.endpointType === endpointType ? metadata.catalog : null;
  const requiresApiKey = !hasApiKey && (endpointType === "anthropic" || endpointType === "google");
  const cannotSubmit =
    isSaving || !activeCatalog || (isChatModel && isPrefilling) || requiresApiKey;
  const thinkingModelId = modelId.trim();
  const { reasoningSummary, ...generalParameters } =
    metadata.catalog.modelType === "chat" ? metadata.catalog.customParameterSchema.properties : {};
  const parameterValues = model?.parameters ?? {};

  useEffect(() => {
    setCatalogError(false);
    if (endpointType === initialEndpointType) {
      setMetadata({ endpointType, catalog });
      return;
    }
    const controller = new AbortController();
    void listModelProviderModelCards(providerId, endpointType, controller.signal)
      .then((nextCatalog) => {
        if (!controller.signal.aborted) setMetadata({ endpointType, catalog: nextCatalog });
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalogError(true);
      });
    return () => controller.abort();
  }, [providerId, endpointType, initialEndpointType, catalog, loadAttempt]);

  const submitForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (cannotSubmit || !activeCatalog) return;
    const formData = new FormData(event.currentTarget);
    const common = {
      source: "custom" as const,
      endpointType,
      modelId: modelId.trim(),
      enabled: formData.get("enabled") === "on",
    };
    if (activeCatalog.modelType !== "chat") {
      onSubmit({
        ...common,
      });
      return;
    }
    const thinkingLevels = modelThinkingLevelsSchema.parse(formData.getAll("thinkingLevels"));
    const rawMode = formData.get("thinkingMode");
    const thinkingMode = rawMode ? modelThinkingModeSchema.parse(rawMode) : undefined;
    const contextLength = String(formData.get("contextLength") ?? "");
    const selectedCapabilities = new Set(formData.getAll("capabilities"));
    onSubmit({
      ...common,
      ...(contextLength ? { contextLength: Number(contextLength) } : {}),
      capabilities: modelCapabilityOptions
        .filter(({ value }) => selectedCapabilities.has(value))
        .map(({ value }) => value),
      parameters: readModelParameterValues(formData, activeCatalog.customParameterSchema),
      thinkingLevels,
      ...(thinkingMode ? { thinkingMode } : {}),
    });
  };

  return (
    <form className="mt-4 max-h-[70vh] space-y-4 overflow-y-auto pr-1" onSubmit={submitForm}>
      <label className="grid gap-1.5 text-sm">
        <span>{t("端点类型")}</span>
        <select
          name="endpointType"
          value={endpointType}
          disabled={isSaving}
          required
          className={fieldClassName}
          onChange={(event) => {
            const next = event.currentTarget.value as ModelEndpointType;
            setEndpointType(next);
            setIsPrefilling(isChatModelEndpoint(next));
          }}
        >
          {endpoints.map((value) => (
            <option key={value} value={value}>
              {t(modelEndpointLabels[value])}
            </option>
          ))}
        </select>
      </label>

      {requiresApiKey ? (
        <p className="text-sm text-destructive">{t("此端点类型需要提供商配置 API Key。")}</p>
      ) : null}

      <div className="space-y-4">
        <CustomModelFields
          model={model}
          modelId={modelId}
          onModelIdChange={setModelId}
          disabled={isSaving}
          chatOnly={isChatModel}
          placeholder={t("例如：custom-model")}
        />
        {isChatModel ? (
          <>
            <ModelThinkingFields
              key={`${providerId}:${thinkingModelId}`}
              providerId={providerId}
              endpointType={endpointType}
              modelId={thinkingModelId}
              saved={model?.modelId === thinkingModelId ? model : undefined}
              disabled={isSaving}
              onLoadingChange={setIsPrefilling}
            />
            {endpointType === "openai-response" && reasoningSummary ? (
              <ModelParameterField
                name="reasoningSummary"
                property={reasoningSummary}
                value={parameterValues["reasoningSummary"]}
                disabled={isSaving || !activeCatalog}
              />
            ) : null}
            <label className="grid gap-1.5 text-sm">
              <span>{t("上下文长度（Token，可选）")}</span>
              <input
                name="contextLength"
                type="number"
                min={1}
                step={1}
                disabled={isSaving}
                defaultValue={model?.contextLength ?? ""}
                className={fieldClassName}
              />
              <span className="text-xs leading-5 text-muted-foreground">
                {t("自动压缩需要模型上下文长度")}
              </span>
            </label>
            <ModelParameterFields
              properties={generalParameters}
              values={parameterValues}
              disabled={isSaving || !activeCatalog}
            />
          </>
        ) : endpointType === "openai-videos" ? (
          <p className="text-xs text-muted-foreground">
            {t("视频生成模型仅需配置模型 ID 和启用状态。")}
          </p>
        ) : null}
      </div>

      {catalogError ? (
        <div className="flex items-center gap-2 text-sm text-destructive">
          <span>{t("无法加载模型配置，请重试。")}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setLoadAttempt((value) => value + 1)}
          >
            {t("重试")}
          </Button>
        </div>
      ) : !activeCatalog ? (
        <p className="text-sm text-muted-foreground">{t("正在加载模型配置…")}</p>
      ) : null}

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
      <div className="sticky bottom-0 flex justify-end gap-2 bg-background pt-2">
        <Button type="button" variant="outline" disabled={isSaving} onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button type="submit" disabled={cannotSubmit}>
          {isSaving ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : null}
          {t("保存模型")}
        </Button>
      </div>
    </form>
  );
}

function CustomModelFields({
  model,
  modelId,
  onModelIdChange,
  disabled,
  chatOnly,
  placeholder,
}: {
  readonly model: ModelProviderModel | null;
  readonly modelId: string;
  readonly onModelIdChange: (value: string) => void;
  readonly disabled: boolean;
  readonly chatOnly: boolean;
  readonly placeholder: string;
}) {
  useLocaleStore((state) => state.locale);

  return (
    <>
      <label className="grid gap-1.5 text-sm">
        <span>{t("模型 ID")}</span>
        <input
          name="modelId"
          required
          maxLength={200}
          disabled={disabled}
          autoFocus
          autoComplete="off"
          value={modelId}
          onChange={(event) => onModelIdChange(event.currentTarget.value)}
          placeholder={placeholder}
          className={fieldClassName}
        />
      </label>
      {chatOnly ? (
        <fieldset className="space-y-2">
          <legend className="text-sm">{t("模型能力")}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {modelCapabilityOptions.map(({ value, label }) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <input
                  name="capabilities"
                  type="checkbox"
                  value={value}
                  disabled={disabled}
                  defaultChecked={model?.capabilities.includes(value) ?? false}
                  className="size-4"
                />
                <span>{t(label)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
    </>
  );
}
