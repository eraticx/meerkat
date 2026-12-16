import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Check, ChevronDown, LoaderCircle } from "lucide-react";
import type {
  CreateModelProviderModelRequest,
  ImageModelSpecification,
  ImageOperation,
  ImageProvider,
  ListModelProviderModelCardsResponse,
  ModelProviderModel,
} from "@meerkat/protocol";
import { Button } from "@/components/ui/button";
import { imageProviderLabels, imageQualityLabels } from "@/lib/model-endpoints";
import { t, useLocaleStore } from "@/lib/i18n";

const capabilityOptions = [
  { value: "text-to-image", label: "文生图" },
  { value: "image-to-image", label: "图生图" },
  { value: "image-edit", label: "图片编辑" },
] as const;
const fieldClassName =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-60";

/** 图片模型配置使用当前提供商的服务商和模型目录。 */
export interface ImageModelFormProps {
  readonly model: ModelProviderModel | null;
  readonly catalog: Extract<ListModelProviderModelCardsResponse, { modelType: "image" }>;
  readonly initialModelId: string | undefined;
  readonly imageProvider: ImageProvider | undefined;
  readonly isSaving: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (values: CreateModelProviderModelRequest) => void;
}

/**
 * 按服务商展示图片模型配置。
 * @param props - 当前模型、目录、上游预填 ID 和保存回调。
 * @returns OpenAI 的模型 ID 表单或 Agnes 的规格选择表单。
 */
export function ImageModelForm(props: ImageModelFormProps) {
  return props.imageProvider === "openai" ? (
    <OpenAIImageModelForm {...props} />
  ) : (
    <AgnesImageModelForm {...props} />
  );
}

/** 输入实际请求使用的 OpenAI 兼容模型 ID。目录项用于输入建议。 */
function OpenAIImageModelForm({ model, catalog, initialModelId, ...form }: ImageModelFormProps) {
  useLocaleStore((state) => state.locale);
  const [input, setInput] = useState(model?.modelId ?? initialModelId ?? "");
  const suggestionsId = useId();
  const modelId = input.trim();
  const current = model?.modelId === modelId ? model : undefined;
  const name = modelId.split("/").at(-1);
  const profileId =
    current?.imageProfileId ??
    (name?.startsWith("gpt-image-") ? name.replace(/-\d{4}-\d{2}-\d{2}$/, "") : name);
  const preset = catalog.imageModels.find((entry) => entry.modelId === profileId);
  const specification = preset ?? catalog.fallbackSpecification;
  const savedCapabilities = current?.imageCapabilities;

  return (
    <ImageModelFormLayout {...form} model={model} values={modelId ? { modelId } : null}>
      <label className="grid gap-2 text-sm">
        <span className="font-medium">{t("模型 ID")}</span>
        <input
          autoFocus
          autoComplete="off"
          required
          maxLength={200}
          disabled={form.isSaving}
          value={input}
          list={suggestionsId}
          className={fieldClassName}
          placeholder={t("例如：{modelId}", { modelId: "gpt-image-2.6-flare" })}
          onChange={(event) => setInput(event.currentTarget.value)}
        />
      </label>
      <datalist id={suggestionsId}>
        {catalog.imageModels.map(({ modelId, name }) => (
          <option key={modelId} value={modelId} label={t(name)} />
        ))}
      </datalist>
      {modelId && specification ? (
        <ImageModelSpecificationCard
          specification={specification}
          imageCapabilities={savedCapabilities?.length ? savedCapabilities : undefined}
          savedSizes={current?.imageSizes}
          compatibilityFallback={!preset}
          changedCapabilities={savedCapabilities?.length === 0}
        />
      ) : null}
    </ImageModelFormLayout>
  );
}

/** 用已知 Agnes 模型规格约束直接选择的模型及代理 ID。 */
function AgnesImageModelForm({ model, catalog, initialModelId, ...form }: ImageModelFormProps) {
  useLocaleStore((state) => state.locale);
  const presets = catalog.imageModels;
  const initialId = model?.modelId ?? initialModelId;
  const [selection, setSelection] = useState(
    initialId
      ? (presets.find((preset) => preset.modelId === initialId)?.modelId ?? "mapping")
      : (presets[0]?.modelId ?? "mapping"),
  );
  const [mappedId, setMappedId] = useState(initialId ?? "");
  const [profileId, setProfileId] = useState(model?.imageProfileId ?? "");
  const { isSaving } = form;
  const mapping = selection === "mapping";
  const modelId = mapping ? mappedId.trim() : selection;
  const direct = presets.find((preset) => preset.modelId === modelId.split("/").at(-1));
  const profile =
    direct ?? (mapping ? presets.find((preset) => preset.modelId === profileId) : undefined);
  const current = model?.modelId === modelId ? model : undefined;
  const capabilities = profile?.imageCapabilities ?? [];
  const effectiveCapabilities = current?.imageCapabilities ?? [];
  const changedCapabilities = Boolean(
    current &&
    profile &&
    (capabilities.length !== effectiveCapabilities.length ||
      capabilities.some((value) => !effectiveCapabilities.includes(value))),
  );

  return (
    <ImageModelFormLayout
      {...form}
      model={model}
      values={
        modelId && profile
          ? {
              modelId,
              imageCapabilities: [...capabilities],
              imageProfileId: mapping && !direct ? profile.modelId : null,
            }
          : null
      }
    >
      <label className="grid gap-2 text-sm">
        <span className="font-medium">{t("模型")}</span>
        <div className="relative">
          <select
            autoFocus
            value={selection}
            disabled={isSaving}
            required
            className={`${fieldClassName} appearance-none pr-9`}
            onChange={(event) => setSelection(event.target.value)}
          >
            {presets.map((preset) => (
              <option key={preset.modelId} value={preset.modelId}>
                {preset.name}
              </option>
            ))}
            <option value="mapping">{t("映射模型 ID…")}</option>
          </select>
          <ChevronDown
            aria-hidden="true"
            className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
        </div>
      </label>

      {mapping ? (
        <div className="space-y-4 rounded-lg border bg-muted/20 p-4">
          <label className="grid gap-2 text-sm">
            <span>{t("接口模型 ID")}</span>
            <input
              value={mappedId}
              required
              maxLength={200}
              disabled={isSaving}
              autoComplete="off"
              placeholder={t("填写服务商提供的模型 ID 或别名")}
              className={fieldClassName}
              onChange={(event) => setMappedId(event.target.value)}
            />
            <span className="text-xs leading-5 text-muted-foreground">
              {t("该 ID 将作为请求中的 model 参数发送，可使用服务商配置的别名。")}
            </span>
          </label>
          <label className="grid gap-2 text-sm">
            <span>{t("采用的模型规格")}</span>
            <select
              value={direct?.modelId ?? profileId}
              required
              disabled={isSaving || Boolean(direct) || !presets.length}
              className={fieldClassName}
              onChange={(event) => setProfileId(event.target.value)}
            >
              <option value="" disabled>
                {t("请选择模型规格")}
              </option>
              {presets.map((preset) => (
                <option key={preset.modelId} value={preset.modelId}>
                  {preset.name}
                </option>
              ))}
            </select>
          </label>
          <p className="text-xs leading-5 text-muted-foreground">
            {t("请求的 model 参数使用上方 ID；所选规格决定能力和输出参数限制。")}
          </p>
        </div>
      ) : null}

      {profile ? (
        <ImageModelSpecificationCard
          specification={profile}
          savedSizes={current?.imageSizes}
          changedCapabilities={changedCapabilities}
        />
      ) : null}
    </ImageModelFormLayout>
  );
}

/** 按供应商规格和已保存的配置展示能力、输出选项和画布尺寸。 */
function ImageModelSpecificationCard({
  specification,
  imageCapabilities = specification.imageCapabilities,
  savedSizes,
  compatibilityFallback = false,
  changedCapabilities = false,
}: {
  readonly specification: ImageModelSpecification;
  readonly imageCapabilities?: readonly ImageOperation[] | undefined;
  readonly savedSizes?: readonly string[] | undefined;
  readonly compatibilityFallback?: boolean;
  readonly changedCapabilities?: boolean;
}) {
  const { aspectRatios, resolutions, defaultCanvasSizes, qualities } = specification;
  const hasSavedSizes = Boolean(savedSizes?.length);
  const canvasSizes = hasSavedSizes ? savedSizes : defaultCanvasSizes;
  return (
    <section aria-label={t("模型规格")} className="space-y-4 rounded-lg border bg-muted/20 p-4">
      <div>
        <p className="mb-2 text-xs text-muted-foreground">{t("支持能力")}</p>
        <div className="flex flex-wrap gap-2">
          {capabilityOptions
            .filter(({ value }) => imageCapabilities.includes(value))
            .map(({ value, label }) => (
              <span
                key={value}
                className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs"
              >
                <Check aria-hidden="true" className="size-3.5 text-primary" />
                {t(label)}
              </span>
            ))}
        </div>
      </div>
      <div className="grid gap-1.5 text-xs">
        <span className="text-muted-foreground">{t("输出规格")}</span>
        {resolutions.length ? <span>{resolutions.join(" / ")}</span> : null}
        {aspectRatios.length && (!canvasSizes?.length || resolutions.length) ? (
          <span className="leading-5">{aspectRatios.join(" · ")}</span>
        ) : null}
        {canvasSizes?.length ? (
          <div className="grid gap-1 leading-5">
            {hasSavedSizes ? (
              <span className="text-muted-foreground">{t("已保存的画布尺寸")}</span>
            ) : null}
            <span className="tabular-nums">
              {canvasSizes.map((size) => size.replace("x", "×")).join(" · ")}
            </span>
          </div>
        ) : null}
        {qualities?.length ? (
          <div className="grid gap-1 leading-5">
            <span className="text-muted-foreground">{t("清晰度")}</span>
            <span>{qualities.map((quality) => t(imageQualityLabels[quality])).join(" / ")}</span>
          </div>
        ) : null}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {t(
          compatibilityFallback
            ? "此模型采用 OpenAI 兼容规格，实际能力和输出选项以服务商为准。"
            : "能力与默认输出规格来自内置模型资料。",
        )}
      </p>
      {changedCapabilities ? (
        <p className="text-xs leading-5 text-muted-foreground">
          {t("保存后将使用此处展示的模型默认能力。")}
        </p>
      ) : null}
    </section>
  );
}

type ImageModelValues = Pick<
  Extract<CreateModelProviderModelRequest, { source: "custom" }>,
  "modelId" | "imageCapabilities" | "imageProfileId"
>;

/** 共享图片模型的服务商、启用开关和保存操作。values 为 null 时阻止保存。 */
function ImageModelFormLayout({
  model,
  imageProvider,
  isSaving,
  onCancel,
  onSubmit,
  values,
  children,
}: Omit<ImageModelFormProps, "catalog" | "initialModelId"> & {
  readonly values: ImageModelValues | null;
  readonly children: ReactNode;
}) {
  const [enabled, setEnabled] = useState(model?.enabled ?? true);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving || !values) return;
    onSubmit({ source: "custom", endpointType: "openai-images", enabled, ...values });
  };

  return (
    <form className="mt-4 max-h-[70vh] space-y-5 overflow-y-auto pr-1" onSubmit={submit}>
      <div className="flex items-center justify-between gap-4 text-sm">
        <span className="text-muted-foreground">{t("服务商")}</span>
        <span className="rounded-md bg-muted px-2.5 py-1 font-medium">
          {imageProvider ? imageProviderLabels[imageProvider] : t("未选择服务商")}
        </span>
      </div>
      {!imageProvider ? (
        <p className="text-xs text-muted-foreground">{t("请在提供商设置中选择图片服务商。")}</p>
      ) : null}
      {children}
      <label className="flex cursor-pointer items-center justify-between gap-4 border-t pt-4 text-sm">
        <span>{t("启用模型")}</span>
        <span className="relative inline-flex">
          <input
            type="checkbox"
            role="switch"
            className="peer sr-only"
            checked={enabled}
            disabled={isSaving}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          <span
            aria-hidden="true"
            className="h-5 w-9 rounded-full bg-input transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-4 after:rounded-full after:bg-background after:shadow-sm after:transition-transform peer-checked:bg-primary peer-checked:after:translate-x-4 peer-focus-visible:ring-3 peer-focus-visible:ring-ring/40 peer-disabled:opacity-50"
          />
        </span>
      </label>
      <div className="sticky bottom-0 flex justify-end gap-2 bg-background pt-2">
        <Button type="button" variant="outline" disabled={isSaving} onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button type="submit" disabled={isSaving || !values}>
          {isSaving ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : null}
          {t("保存模型")}
        </Button>
      </div>
    </form>
  );
}
