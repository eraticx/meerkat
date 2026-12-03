import { Dialog } from "@base-ui/react/dialog";
import { useEffect, type SetStateAction } from "react";
import { useShallow } from "zustand/react/shallow";
import { AlertCircle, X } from "lucide-react";
import { useSearchParams } from "react-router";

import { defaultModelEndpoint } from "@/lib/model-endpoints";
import type {
  ListModelProviderModelCardsResponse,
  ModelProvider,
  ModelProviderAvailableModel,
  ModelProviderModel,
} from "@meerkat/protocol";

import { DeleteModelDialog } from "@/features/settings/components/model-delete-dialog";
import { ModelForm, type ModelFormValues } from "@/features/settings/components/model-form";
import { ModelList } from "@/features/settings/components/model-list";
import {
  ModelProviderForm,
  type ModelProviderFormValues,
} from "@/features/settings/components/model-provider-form";
import { ProviderList } from "@/features/settings/components/provider-list";
import { ProviderDeleteDialog } from "@/features/settings/components/provider-delete-dialog";
import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { Button } from "@/components/ui/button";
import {
  createModelProvider,
  createModelProviderModel,
  deleteModelProvider,
  deleteModelProviderModel,
  getModelProvider,
  listModelProviderAvailableModels,
  listModelProviderModelCards,
  listModelProviders,
  updateModelProvider,
  updateModelProviderModel,
} from "@/lib/api/model-providers";
import { getQuickModel } from "@/lib/api/quick-model";
import {
  type DeletingModelState,
  type ModelFormState,
  type ProviderFormState,
  useSettingsStore,
} from "@/features/settings/state/settings-store";

import {
  omitProviderEntry,
  settingsErrorMessage,
  toCreateProviderRequest,
  toUpdateProviderRequest,
} from "@/features/settings/lib/settings-page-helpers";
import { t, useLocaleStore } from "@/lib/i18n";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

/**
 * Renders category-specific providers and their catalog-backed or custom models.
 *
 * @returns The settings workspace with provider/model CRUD dialogs and error state.
 */
export function SettingsPage() {
  useLocaleStore((state) => state.locale);
  const [searchParams, setSearchParams] = useSearchParams();
  const targetProviderId = searchParams.get("providerId");
  const targetModelId = searchParams.get("modelId");
  const {
    providers,
    quick,
    selectedProviderId,
    providerFormState,
    modelFormState,
    deletingModel,
    deletingProvider,
    catalogs,
    availableModels,
    isLoading,
    isSaving,
    loadingProviderId,
    loadingCatalogProviderId,
    loadingAvailableModelsProviderId,
    error,
  } = useSettingsStore(useShallow((state) => state.model));
  const setField = useSettingsStore((state) => state.setModelField);
  const reset = useSettingsStore((state) => state.resetModel);
  const setProviders = (update: SetStateAction<ModelProvider[]>) => setField("providers", update);
  const setSelectedProviderId = (update: SetStateAction<string | null>) =>
    setField("selectedProviderId", update);
  const setProviderFormState = (update: SetStateAction<ProviderFormState>) =>
    setField("providerFormState", update);
  const setModelFormState = (update: SetStateAction<ModelFormState>) =>
    setField("modelFormState", update);
  const setDeletingModel = (update: SetStateAction<DeletingModelState | null>) =>
    setField("deletingModel", update);
  const setDeletingProvider = (update: SetStateAction<ModelProvider | null>) =>
    setField("deletingProvider", update);
  const setCatalogs = (
    update: SetStateAction<Readonly<Record<string, ListModelProviderModelCardsResponse>>>,
  ) => setField("catalogs", update);
  const setAvailableModels = (
    update: SetStateAction<Readonly<Record<string, readonly ModelProviderAvailableModel[]>>>,
  ) => setField("availableModels", update);
  const setIsLoading = (value: boolean) => setField("isLoading", value);
  const setIsSaving = (value: boolean) => setField("isSaving", value);
  const setLoadingProviderId = (update: SetStateAction<string | null>) =>
    setField("loadingProviderId", update);
  const setLoadingCatalogProviderId = (update: SetStateAction<string | null>) =>
    setField("loadingCatalogProviderId", update);
  const setLoadingAvailableModelsProviderId = (update: SetStateAction<string | null>) =>
    setField("loadingAvailableModelsProviderId", update);
  const setError = (update: SetStateAction<string | null>) => setField("error", update);

  useEffect(() => {
    reset();
    const controller = new AbortController();
    void Promise.all([listModelProviders(controller.signal), getQuickModel(controller.signal)])
      .then(([{ providers: loadedProviders }, settings]) => {
        if (controller.signal.aborted) return;
        setProviders(loadedProviders);
        setField("quick", settings.quick);
        setSelectedProviderId(loadedProviders[0]?.id ?? null);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(settingsErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => {
      controller.abort();
      reset();
    };
  }, [reset]);

  // Consume a configuration link once, after providers load; retain stable internal IDs.
  useEffect(() => {
    if (isLoading || (!targetProviderId && !targetModelId)) return;
    const controller = new AbortController();
    const clearTarget = () =>
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete("providerId");
          next.delete("modelId");
          return next;
        },
        { replace: true },
      );
    const provider = providers.find(({ id }) => id === targetProviderId);
    const model = provider?.models.find(({ id }) => id === targetModelId);
    if (!provider || !model) {
      setField("error", t("目标模型不存在或已被删除，请重新选择。"));
      clearTarget();
      return;
    }
    setField("selectedProviderId", provider.id);
    setField("loadingCatalogProviderId", provider.id);
    void listModelProviderModelCards(provider.id, model.endpointType)
      .then((catalog) => {
        if (controller.signal.aborted) return;
        setField("catalogs", (current) => ({
          ...current,
          [`${provider.id}:${model.endpointType}`]: catalog,
        }));
        setField("modelFormState", { kind: "edit", providerId: provider.id, model, catalog });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setField("error", settingsErrorMessage(cause));
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setField("loadingCatalogProviderId", null);
        clearTarget();
      });
    return () => controller.abort();
  }, [isLoading, providers, setField, setSearchParams, targetProviderId, targetModelId]);

  const selectedProvider = providers.find(({ id }) => id === selectedProviderId) ?? null;

  const submitProvider = async (values: ModelProviderFormValues) => {
    if (isSaving || !providerFormState) return;
    setError(null);
    setIsSaving(true);
    try {
      if (providerFormState.kind === "create") {
        const provider = await createModelProvider(toCreateProviderRequest(values));
        setProviders((current) => [...current, provider]);
        setSelectedProviderId(provider.id);
      } else {
        const provider = await updateModelProvider(
          providerFormState.provider.id,
          toUpdateProviderRequest(values),
        );
        setProviders((current) =>
          current.map((candidate) => (candidate.id === provider.id ? provider : candidate)),
        );
        setAvailableModels((current) => omitProviderEntry(current, provider.id));
        setCatalogs((current) =>
          Object.fromEntries(
            Object.entries(current).filter(([key]) => !key.startsWith(`${provider.id}:`)),
          ),
        );
      }
      setProviderFormState(null);
    } catch (cause) {
      setError(settingsErrorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  };

  const editProvider = async (provider: ModelProvider) => {
    if (isSaving || loadingProviderId) return;
    setError(null);
    setLoadingProviderId(provider.id);
    try {
      setProviderFormState({ kind: "edit", provider: await getModelProvider(provider.id) });
    } catch (cause) {
      setError(settingsErrorMessage(cause));
    } finally {
      setLoadingProviderId(null);
    }
  };

  /** 打开新增或编辑表单，上游预填 ID 只属于本次新增。 */
  const openModelForm = async (
    provider: ModelProvider,
    model?: ModelProviderModel,
    initialModelId?: string,
  ) => {
    if (isSaving || loadingCatalogProviderId) return;
    setError(null);
    setLoadingCatalogProviderId(provider.id);
    try {
      const endpointType = model?.endpointType ?? defaultModelEndpoint(provider);
      const key = `${provider.id}:${endpointType}`;
      const catalog =
        catalogs[key] ?? (await listModelProviderModelCards(provider.id, endpointType));
      setCatalogs((current) => ({ ...current, [key]: catalog }));
      setModelFormState(
        model
          ? { kind: "edit", providerId: provider.id, model, catalog }
          : { kind: "create", providerId: provider.id, catalog, initialModelId },
      );
    } catch (cause) {
      setError(settingsErrorMessage(cause));
    } finally {
      setLoadingCatalogProviderId(null);
    }
  };

  const submitModel = async (values: ModelFormValues) => {
    if (isSaving || !modelFormState) return;
    setError(null);
    setIsSaving(true);
    try {
      const model =
        modelFormState.kind === "create"
          ? await createModelProviderModel(modelFormState.providerId, values)
          : await updateModelProviderModel(
              modelFormState.providerId,
              modelFormState.model.id,
              values,
            );
      setProviders((current) =>
        current.map((provider) => {
          if (provider.id !== modelFormState.providerId) return provider;
          const models =
            modelFormState.kind === "create"
              ? [...provider.models, model]
              : provider.models.map((candidate) => (candidate.id === model.id ? model : candidate));
          return { ...provider, models };
        }),
      );
      if (
        modelFormState.kind === "edit" &&
        model.type !== "chat" &&
        quick?.providerId === modelFormState.providerId &&
        quick.modelId === model.id
      ) {
        setField("quick", null);
      }
      setModelFormState(null);
    } catch (cause) {
      setError(settingsErrorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  };

  const closeModelForm = () => {
    setModelFormState(null);
    setError(null);
  };

  const loadAvailableModels = async (providerId: string) => {
    if (isSaving || loadingAvailableModelsProviderId) return;
    setError(null);
    setLoadingAvailableModelsProviderId(providerId);
    try {
      const models = await listModelProviderAvailableModels(providerId);
      setAvailableModels((current) => ({ ...current, [providerId]: models }));
    } catch (cause) {
      setError(settingsErrorMessage(cause));
    } finally {
      setLoadingAvailableModelsProviderId(null);
    }
  };

  const confirmModelDeletion = async () => {
    if (isSaving || !deletingModel) return;
    setError(null);
    setIsSaving(true);
    try {
      await deleteModelProviderModel(deletingModel.providerId, deletingModel.model.id);
      if (
        quick?.providerId === deletingModel.providerId &&
        quick.modelId === deletingModel.model.id
      ) {
        setField("quick", null);
      }
      setProviders((current) =>
        current.map((provider) =>
          provider.id === deletingModel.providerId
            ? {
                ...provider,
                models: provider.models.filter(({ id }) => id !== deletingModel.model.id),
              }
            : provider,
        ),
      );
      setDeletingModel(null);
    } catch (cause) {
      setDeletingModel(null);
      setError(settingsErrorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  };

  const confirmProviderDeletion = async () => {
    if (isSaving || !deletingProvider) return;
    setError(null);
    setIsSaving(true);
    try {
      await deleteModelProvider(deletingProvider.id);
      if (quick?.providerId === deletingProvider.id) setField("quick", null);
      const remainingProviders = providers.filter(({ id }) => id !== deletingProvider.id);
      setProviders(remainingProviders);
      if (selectedProviderId === deletingProvider.id) {
        setSelectedProviderId(remainingProviders[0]?.id ?? null);
      }
      setCatalogs((current) =>
        Object.fromEntries(Object.entries(current).filter(([id]) => id !== deletingProvider.id)),
      );
      setAvailableModels((current) => omitProviderEntry(current, deletingProvider.id));
      setDeletingProvider(null);
    } catch (cause) {
      setDeletingProvider(null);
      setError(settingsErrorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  };

  const editedProvider = providerFormState?.kind === "edit" ? providerFormState.provider : null;
  const editedModel = modelFormState?.kind === "edit" ? modelFormState.model : null;
  const modelFormProvider = providers.find(({ id }) => id === modelFormState?.providerId);

  return (
    <div
      className="flex h-full min-h-[600px] min-w-[800px] overflow-hidden bg-background text-foreground"
      data-macos-titlebar={usesMacOsTitleBarOverlay ? "" : undefined}
    >
      <SettingsSidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <header
          className="titlebar-header flex h-14 shrink-0 items-center px-4"
          data-tauri-drag-region
        >
          <h1 className="text-sm font-medium">{t("提供商管理")}</h1>
        </header>
        {error && !modelFormState ? (
          <SettingsError message={error} onClose={() => setError(null)} />
        ) : null}
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(240px,1fr)_minmax(0,2fr)]">
          <ProviderList
            providers={providers}
            selectedProviderId={selectedProviderId}
            isLoading={isLoading}
            isSaving={isSaving}
            loadingProviderId={loadingProviderId}
            onCreate={() => {
              setError(null);
              setProviderFormState({ kind: "create" });
            }}
            onSelect={(providerId) => {
              setSelectedProviderId(providerId);
              setError(null);
            }}
            onEdit={(provider) => void editProvider(provider)}
            onDelete={setDeletingProvider}
          />
          <ModelList
            provider={selectedProvider}
            availableModels={selectedProvider ? availableModels[selectedProvider.id] : undefined}
            isSaving={isSaving}
            isLoadingCatalog={loadingCatalogProviderId === selectedProvider?.id}
            isLoadingAvailableModels={loadingAvailableModelsProviderId === selectedProvider?.id}
            onCreate={(provider) => void openModelForm(provider)}
            onEdit={(provider, model) => void openModelForm(provider, model)}
            onDelete={(provider, model) => setDeletingModel({ providerId: provider.id, model })}
            onLoadAvailableModels={
              selectedProvider ? (provider) => void loadAvailableModels(provider.id) : undefined
            }
            onSelectAvailableModel={(provider, modelId) =>
              void openModelForm(provider, undefined, modelId)
            }
          />
        </div>

        <Dialog.Root
          open={providerFormState !== null}
          onOpenChange={(open) => !open && !isSaving && setProviderFormState(null)}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
            <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-[40rem] max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 rounded-md border bg-background p-5 text-foreground shadow-lg outline-none">
              <Dialog.Title className="text-base font-semibold">
                {providerFormState?.kind === "edit" ? t("编辑提供商") : t("新增提供商")}
              </Dialog.Title>
              <ModelProviderForm
                key={editedProvider?.id ?? "create"}
                provider={editedProvider}
                isSaving={isSaving}
                onCancel={() => setProviderFormState(null)}
                onSubmit={(values) => void submitProvider(values)}
              />
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>

        <Dialog.Root
          open={modelFormState !== null}
          onOpenChange={(open) => !open && !isSaving && closeModelForm()}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
            <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-[32rem] max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 rounded-md border bg-background p-5 text-foreground shadow-lg outline-none">
              <Dialog.Title className="text-base font-semibold">
                {modelFormState?.kind === "edit" ? t("编辑模型") : t("新增模型")}
              </Dialog.Title>
              {modelFormState?.kind === "edit" ? (
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {t("此配置会影响所有使用该模型的场景")}
                </p>
              ) : null}
              {error ? <SettingsError message={error} onClose={() => setError(null)} /> : null}
              {modelFormState && modelFormProvider ? (
                <ModelForm
                  key={editedModel?.id ?? `create:${modelFormState.providerId}`}
                  model={editedModel}
                  providerId={modelFormProvider.id}
                  providerType={modelFormProvider.type}
                  imageProvider={modelFormProvider.imageProvider}
                  hasApiKey={modelFormProvider.credential.hasApiKey}
                  catalog={modelFormState.catalog}
                  initialModelId={
                    modelFormState.kind === "create" ? modelFormState.initialModelId : undefined
                  }
                  isSaving={isSaving}
                  onCancel={closeModelForm}
                  onSubmit={(values) => void submitModel(values)}
                />
              ) : null}
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>

        <DeleteModelDialog
          model={deletingModel?.model ?? null}
          usedForQuickTasks={Boolean(
            deletingModel &&
            quick?.providerId === deletingModel.providerId &&
            quick.modelId === deletingModel.model.id,
          )}
          isSaving={isSaving}
          onClose={() => setDeletingModel(null)}
          onConfirm={() => void confirmModelDeletion()}
        />
        <ProviderDeleteDialog
          provider={deletingProvider}
          usedForQuickTasks={Boolean(deletingProvider && quick?.providerId === deletingProvider.id)}
          isSaving={isSaving}
          onClose={() => setDeletingProvider(null)}
          onConfirm={() => void confirmProviderDeletion()}
        />
      </main>
    </div>
  );
}

function SettingsError({
  message,
  onClose,
}: {
  readonly message: string;
  readonly onClose: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex shrink-0 items-center gap-2 border-y border-destructive/20 bg-destructive/8 px-4 py-2 text-sm text-destructive"
    >
      <AlertCircle className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{message}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("关闭错误提示")}
        title={t("关闭")}
        onClick={onClose}
      >
        <X />
      </Button>
    </div>
  );
}
