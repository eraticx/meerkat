import { LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";

import type { ModelProvider } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";
import { modelProviderTypeLabels } from "@/lib/model-endpoints";

interface ProviderListProps {
  readonly providers: readonly ModelProvider[];
  readonly selectedProviderId: string | null;
  readonly isLoading: boolean;
  readonly isSaving: boolean;
  readonly loadingProviderId: string | null;
  readonly onCreate: () => void;
  readonly onSelect: (providerId: string) => void;
  readonly onEdit: (provider: ModelProvider) => void;
  readonly onDelete: (provider: ModelProvider) => void;
}

/**
 * Renders configured credentials and provider-level actions.
 *
 * @param props - Provider collection, selection/loading state and action callbacks.
 * @returns The provider-management list pane.
 */
export function ProviderList({
  providers,
  selectedProviderId,
  isLoading,
  isSaving,
  loadingProviderId,
  onCreate,
  onSelect,
  onEdit,
  onDelete,
}: ProviderListProps) {
  useLocaleStore((state) => state.locale);
  return (
    <section aria-label={t("模型提供商")} className="flex min-h-0 flex-col border-r">
      <div className="flex h-12 shrink-0 items-center justify-between border-b px-4">
        <h2 className="text-sm font-medium">{t("提供商")}</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={isSaving || loadingProviderId !== null}
          aria-label={t("新增提供商")}
          title={t("新增提供商")}
          onClick={onCreate}
        >
          <Plus />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {isLoading ? (
          <div className="flex h-28 items-center justify-center text-muted-foreground">
            <LoaderCircle className="size-5 animate-spin" aria-label={t("正在加载模型提供商")} />
          </div>
        ) : providers.length === 0 ? (
          <div className="flex flex-col items-center gap-3 px-3 py-10 text-center">
            <p className="text-sm font-medium">{t("尚未配置提供商")}</p>
            <Button type="button" disabled={isSaving} onClick={onCreate}>
              <Plus data-icon="inline-start" />
              {t("新增提供商")}
            </Button>
          </div>
        ) : (
          <div className="space-y-1">
            {providers.map((provider) => (
              <ProviderRow
                key={provider.id}
                provider={provider}
                isSelected={provider.id === selectedProviderId}
                isSaving={isSaving}
                loadingProviderId={loadingProviderId}
                onSelect={onSelect}
                onEdit={onEdit}
                onDelete={onDelete}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function ProviderRow({
  provider,
  isSelected,
  isSaving,
  loadingProviderId,
  onSelect,
  onEdit,
  onDelete,
}: {
  readonly provider: ModelProvider;
  readonly isSelected: boolean;
  readonly isSaving: boolean;
  readonly loadingProviderId: string | null;
  readonly onSelect: (providerId: string) => void;
  readonly onEdit: (provider: ModelProvider) => void;
  readonly onDelete: (provider: ModelProvider) => void;
}) {
  useLocaleStore((state) => state.locale);
  return (
    <div
      className={`flex min-w-0 items-start rounded-md ${isSelected ? "bg-muted" : "hover:bg-muted/60"}`}
    >
      <button
        type="button"
        className="min-w-0 flex-1 px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        onClick={() => onSelect(provider.id)}
      >
        <span className="block truncate text-sm font-medium" data-locale-skip>
          {provider.name}
        </span>
        <span className="mt-1 block text-xs text-muted-foreground">
          {t(modelProviderTypeLabels[provider.type])}
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {t("{status} · {count} 个模型 · {credential}", {
            status: provider.enabled ? t("已启用") : t("已禁用"),
            count: provider.models.length,
            credential: provider.credential.hasApiKey ? t("已配置密钥") : t("无密钥"),
          })}
        </span>
      </button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="mt-1.5 mr-1"
        disabled={isSaving || loadingProviderId !== null}
        aria-label={`${t("编辑提供商")} ${provider.name}`}
        title={t("编辑提供商")}
        onClick={() => onEdit(provider)}
      >
        {loadingProviderId === provider.id ? <LoaderCircle className="animate-spin" /> : <Pencil />}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="mt-1.5 mr-1 text-destructive hover:text-destructive"
        disabled={isSaving || loadingProviderId !== null}
        aria-label={`${t("删除提供商")} ${provider.name}`}
        title={t("删除提供商")}
        onClick={() => onDelete(provider)}
      >
        <Trash2 />
      </Button>
    </div>
  );
}
