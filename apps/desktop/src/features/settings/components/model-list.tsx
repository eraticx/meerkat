import { LoaderCircle, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";

import type {
  ModelProvider,
  ModelProviderAvailableModel,
  ModelProviderModel,
} from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { formatModelEndpointLabel } from "@/lib/model-endpoints";
import { formatModelCapabilities } from "@/lib/model-capabilities";
import { formatNumber, t, useLocaleStore } from "@/lib/i18n";

interface ModelListProps {
  readonly provider: ModelProvider | null;
  readonly availableModels: readonly ModelProviderAvailableModel[] | undefined;
  readonly isSaving: boolean;
  readonly isLoadingCatalog: boolean;
  readonly isLoadingAvailableModels: boolean;
  readonly onCreate: (provider: ModelProvider) => void;
  readonly onEdit: (provider: ModelProvider, model: ModelProviderModel) => void;
  readonly onDelete: (provider: ModelProvider, model: ModelProviderModel) => void;
  readonly onLoadAvailableModels: ((provider: ModelProvider) => void) | undefined;
  readonly onSelectAvailableModel: (provider: ModelProvider, modelId: string) => void;
}

/**
 * Renders the selected credential's configured model collection.
 *
 * @param props - Selected provider, loading states, remote model list and model action callbacks.
 * @returns The model-management detail pane.
 */
export function ModelList({
  provider,
  availableModels,
  isSaving,
  isLoadingCatalog,
  isLoadingAvailableModels,
  onCreate,
  onEdit,
  onDelete,
  onLoadAvailableModels,
  onSelectAvailableModel,
}: ModelListProps) {
  useLocaleStore((state) => state.locale);
  const canLoadModels = provider !== null && onLoadAvailableModels !== undefined;

  return (
    <section aria-label={t("提供商模型")} className="flex min-h-0 min-w-0 flex-col">
      <div className="flex h-12 shrink-0 items-center justify-between gap-4 border-b px-5">
        <h2 className="min-w-0 truncate text-sm font-medium">
          {provider ? t("{name} 的模型", { name: provider.name }) : t("模型")}
        </h2>
        <div className="flex shrink-0 items-center gap-2">
          {canLoadModels ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSaving || isLoadingCatalog || isLoadingAvailableModels}
              title={t("通过标准 /models 接口获取模型 ID；不支持时可手动新增。")}
              onClick={() => provider && onLoadAvailableModels?.(provider)}
            >
              {isLoadingAvailableModels ? (
                <LoaderCircle className="animate-spin" data-icon="inline-start" />
              ) : (
                <RefreshCw data-icon="inline-start" />
              )}
              {availableModels && availableModels.length > 0 ? t("重新获取") : t("获取模型")}
            </Button>
          ) : null}
          <Button
            type="button"
            disabled={!provider || isSaving || isLoadingCatalog}
            onClick={() => provider && onCreate(provider)}
          >
            <Plus data-icon="inline-start" />
            {t("新增模型")}
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5">
        {!provider ? (
          <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
            {t("选择提供商后管理模型")}
          </div>
        ) : provider.models.length === 0 ? (
          <div className="py-14 text-center">
            <p className="text-sm font-medium">{t("尚未配置模型")}</p>
          </div>
        ) : (
          provider.models.map((model) => (
            <div
              key={model.id}
              className="flex min-w-0 items-center justify-between gap-6 border-b py-4"
            >
              <div className="min-w-0">
                <h3 className="truncate text-sm font-medium" data-locale-skip>
                  {model.label}
                </h3>
                <p className="mt-1 truncate text-xs text-muted-foreground" data-locale-skip>
                  {model.modelId} ·{" "}
                  {formatModelEndpointLabel(model.endpointType, provider.imageProvider)}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {model.type === "image"
                    ? t("图片生成")
                    : model.type === "video"
                      ? t("视频生成")
                      : formatModelCapabilities(model.capabilities)}{" "}
                  ·{" "}
                  {model.type === "image"
                    ? t(model.enabled ? "已启用" : "已禁用")
                    : t("{status} · {context}", {
                        status: model.enabled ? t("已启用") : t("已禁用"),
                        context:
                          model.type === "video"
                            ? model.endpointType === "minimax-h3-videos"
                              ? "/video_generation"
                              : model.videoOptions?.format === "duration-resolution"
                                ? "duration + resolution + aspect_ratio"
                                : "seconds + size"
                            : formatContextLength(model.contextLength),
                      })}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={isSaving || isLoadingCatalog}
                  aria-label={`${t("编辑模型")} ${model.modelId}`}
                  title={t("编辑模型")}
                  onClick={() => onEdit(provider, model)}
                >
                  <Pencil />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-destructive hover:text-destructive"
                  disabled={isSaving}
                  aria-label={`${t("删除模型")} ${model.modelId}`}
                  title={t("删除模型")}
                  onClick={() => onDelete(provider, model)}
                >
                  <Trash2 />
                </Button>
              </div>
            </div>
          ))
        )}

        {provider && availableModels ? (
          <RemoteModelSection
            provider={provider}
            models={availableModels}
            isSaving={isSaving}
            onSelect={onSelectAvailableModel}
          />
        ) : null}
      </div>
    </section>
  );
}

function RemoteModelSection({
  provider,
  models,
  isSaving,
  onSelect,
}: {
  readonly provider: ModelProvider;
  readonly models: readonly ModelProviderAvailableModel[];
  readonly isSaving: boolean;
  readonly onSelect: (provider: ModelProvider, modelId: string) => void;
}) {
  if (models.length === 0) return null;
  return (
    <section aria-label={t("接口返回的可用模型")} className="mt-4 border-t pt-4">
      <h3 className="text-sm font-medium">{t("接口返回的模型")}</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {t(
          provider.type === "image"
            ? "点击模型 ID 新增模型，服务商沿用提供商设置。"
            : "点击模型 ID 新增模型，并选择对应的端点类型",
        )}
      </p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {models.map(({ id }) => (
          <li key={id}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSaving}
              onClick={() => onSelect(provider, id)}
            >
              <span data-locale-skip>{id}</span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function formatContextLength(contextLength: number | undefined): string {
  return contextLength ? `${formatNumber(contextLength)} Token` : t("未设置上下文");
}
