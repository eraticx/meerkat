import { useState, type FormEvent } from "react";
import { Eye, EyeOff, LoaderCircle } from "lucide-react";

import {
  imageProviderSchema,
  modelProviderTypeSchema,
  videoProviderSchema,
  type ImageProvider,
  type ModelProviderDetail,
  type ModelProviderType,
  type VideoProvider,
} from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";
import {
  imageProviderLabels,
  modelProviderTypeLabels,
  videoProviderBaseUrls,
  videoProviderLabels,
} from "@/lib/model-endpoints";

const fieldClassName =
  "h-9 w-full rounded-md border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-60";

/** 已选模型分类、适用的媒体服务商和共享连接。null 表示清除密钥。 */
export interface ModelProviderFormValues {
  readonly type: ModelProviderType;
  /** 仅图片类型提交有效服务商。 */
  readonly imageProvider?: ImageProvider;
  readonly videoProvider?: VideoProvider;
  readonly name: string;
  readonly enabled: boolean;
  readonly baseURL: string;
  readonly apiKey: string | null | undefined;
}

interface ModelProviderFormProps {
  readonly provider: ModelProviderDetail | null;
  readonly isSaving: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (values: ModelProviderFormValues) => void;
}

/**
 * Collects provider settings in the original form layout with inline category selection.
 *
 * @param props - Existing sensitive provider details, save state and form callbacks.
 * @returns A create/edit form with shared connection settings and a category-specific service selection.
 */
export function ModelProviderForm({
  provider,
  isSaving,
  onCancel,
  onSubmit,
}: ModelProviderFormProps) {
  useLocaleStore((state) => state.locale);
  const [type, setType] = useState<ModelProviderType | "">(provider?.type ?? "");
  const [videoProvider, setVideoProvider] = useState<VideoProvider | "">(
    provider ? (provider.videoProvider ?? "") : "agnes",
  );
  const [baseURL, setBaseURL] = useState(provider?.credential.baseURL ?? "");
  const [showsApiKey, setShowsApiKey] = useState(false);
  const defaultVideoBaseURL = videoProvider ? videoProviderBaseUrls[videoProvider] : "";
  const requiresVideoKey = type === "video" && Boolean(videoProvider);
  const isLegacyVideo = provider?.type === "video" && !provider.videoProvider;
  const chooseType = (next: ModelProviderType) => {
    setType(next);
    setBaseURL((current) => {
      if (next === "video" && !current) return defaultVideoBaseURL;
      if (next !== "video" && current === defaultVideoBaseURL) return "";
      return current;
    });
  };
  const submitForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving || !type) return;
    const formData = new FormData(event.currentTarget);
    const imageProvider =
      type === "image" ? imageProviderSchema.safeParse(formData.get("imageProvider")) : undefined;
    if (imageProvider && !imageProvider.success) return;
    const common = {
      name: String(formData.get("name") ?? "").trim(),
      enabled: formData.get("enabled") === "on",
    };
    const apiKey = String(formData.get("apiKey") ?? "");
    onSubmit({
      ...common,
      type,
      ...(imageProvider?.success ? { imageProvider: imageProvider.data } : {}),
      ...(type === "video" && videoProvider ? { videoProvider } : {}),
      baseURL: baseURL.trim(),
      apiKey: provider?.credential.hasApiKey && !apiKey ? null : apiKey || undefined,
    });
  };

  return (
    <form className="mt-4" onSubmit={submitForm}>
      <div className="grid grid-cols-2 items-start gap-x-5 gap-y-4">
        <label className="col-span-2 grid gap-1.5 text-sm">
          <span>{t("提供商名称")}</span>
          <input
            name="name"
            required
            maxLength={100}
            disabled={isSaving}
            autoFocus
            autoComplete="off"
            defaultValue={provider?.name ?? ""}
            placeholder={t("提供商名称")}
            className={fieldClassName}
          />
        </label>

        <fieldset
          disabled={isSaving || provider !== null}
          className="col-span-2 grid gap-1.5 text-sm"
        >
          <legend>{t("提供商类型")}</legend>
          <div className="flex min-h-9 flex-wrap items-center gap-x-5 gap-y-2">
            {modelProviderTypeSchema.options.map((value) => (
              <label key={value} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="providerType"
                  value={value}
                  checked={type === value}
                  required
                  className="size-4"
                  onChange={() => chooseType(value)}
                />
                <span>{t(modelProviderTypeLabels[value])}</span>
              </label>
            ))}
          </div>
          {provider ? (
            <span className="text-xs text-muted-foreground">
              {t("提供商类型创建后不可修改，需要其他类型时请新建提供商。")}
            </span>
          ) : null}
        </fieldset>

        {type === "image" ? (
          <label className="col-span-2 grid gap-1.5 text-sm">
            <span>{t("服务商")}</span>
            <select
              name="imageProvider"
              required
              disabled={isSaving}
              defaultValue={provider ? (provider.imageProvider ?? "") : "agnes"}
              className={fieldClassName}
            >
              <option value="" disabled>
                {t("请选择服务商")}
              </option>
              {imageProviderSchema.options.map((value) => (
                <option key={value} value={value}>
                  {imageProviderLabels[value]}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {type === "video" ? (
          <label className="col-span-2 grid gap-1.5 text-sm">
            <span>{t("服务商")}</span>
            <select
              name="videoProvider"
              value={videoProvider}
              disabled={isSaving || Boolean(provider?.models.length)}
              onChange={(event) => {
                const selected = videoProviderSchema.safeParse(event.currentTarget.value);
                const next = selected.success ? selected.data : "";
                setVideoProvider(next);
                setBaseURL((current) =>
                  !current || current === defaultVideoBaseURL
                    ? next
                      ? videoProviderBaseUrls[next]
                      : ""
                    : current,
                );
              }}
              className={fieldClassName}
            >
              {isLegacyVideo ? <option value="">OpenAI-compatible Videos</option> : null}
              {videoProviderSchema.options.map((value) => (
                <option key={value} value={value}>
                  {videoProviderLabels[value]}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <label className="col-span-2 grid gap-1.5 text-sm">
          <span>Base URL</span>
          <input
            name="baseURL"
            type="url"
            required
            maxLength={2048}
            disabled={isSaving}
            autoComplete="url"
            value={baseURL}
            onChange={(event) => setBaseURL(event.currentTarget.value)}
            placeholder={requiresVideoKey ? defaultVideoBaseURL : "https://api.example.com/v1"}
            className={fieldClassName}
          />
          <span className="text-xs text-muted-foreground">
            {requiresVideoKey
              ? t("填写视频 API 根地址，保留版本和代理前缀。例如 {url}。", {
                  url: defaultVideoBaseURL,
                })
              : t(
                  "填写 API 根地址，添加模型时只能选择当前提供商类型的端点。需要不同类型、地址或密钥时，请分别创建提供商。",
                )}
          </span>
        </label>

        <label className="col-span-2 grid gap-1.5 text-sm">
          <span>API Key{requiresVideoKey ? null : t("（可选）")}</span>
          <span className="relative">
            <input
              name="apiKey"
              type={showsApiKey ? "text" : "password"}
              maxLength={10000}
              required={requiresVideoKey}
              disabled={isSaving}
              autoComplete="new-password"
              defaultValue={provider?.credential.apiKey ?? ""}
              className={`${fieldClassName} pr-10`}
            />
            <button
              type="button"
              disabled={isSaving}
              aria-label={showsApiKey ? t("隐藏 API Key") : t("显示 API Key")}
              title={showsApiKey ? t("隐藏 API Key") : t("显示 API Key")}
              className="absolute top-1/2 right-1 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              onClick={() => setShowsApiKey((current) => !current)}
            >
              {showsApiKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </span>
        </label>

        <label className="col-span-2 flex items-center gap-2 text-sm">
          <input
            name="enabled"
            type="checkbox"
            disabled={isSaving}
            defaultChecked={provider?.enabled ?? true}
            className="size-4"
          />
          <span>{t("启用提供商")}</span>
        </label>
      </div>

      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={isSaving} onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button type="submit" disabled={isSaving || !type}>
          {isSaving ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : null}
          {t("保存提供商")}
        </Button>
      </div>
    </form>
  );
}
