import { deleteModelProvider, deleteUnavailableModelProvider } from "@/lib/api/model-providers";
import { useSettingsStore } from "@/features/settings/state/settings-store";
import { omitProviderEntry, settingsErrorMessage } from "./settings-page-helpers";

/** 完成当前确认的提供商删除，保存成功后再更新列表和相关引用。 */
export async function confirmProviderDeletion(): Promise<void> {
  const { model } = useSettingsStore.getState();
  const target = model.deletingProvider;
  if (!target || model.isSaving) return;
  useSettingsStore.setState({ model: { ...model, isSaving: true, error: null } });

  const providerId = target.provider.id;
  let error: string | null = null;
  try {
    if (target.kind === "unavailable") await deleteUnavailableModelProvider(providerId);
    else await deleteModelProvider(providerId);
  } catch (cause) {
    error = settingsErrorMessage(cause);
  }

  useSettingsStore.setState((state) => {
    const current = state.model;
    if (current.deletingProvider !== target) return state;
    const next = { ...current, deletingProvider: null, isSaving: false, error };
    if (error !== null) return { model: next };
    if (target.kind === "unavailable") {
      return {
        model: {
          ...next,
          unavailableProviders: current.unavailableProviders.filter(({ id }) => id !== providerId),
        },
      };
    }

    const providers = current.providers.filter(({ id }) => id !== providerId);
    return {
      model: {
        ...next,
        providers,
        quick: current.quick?.providerId === providerId ? null : current.quick,
        selectedProviderId:
          current.selectedProviderId === providerId
            ? (providers[0]?.id ?? null)
            : current.selectedProviderId,
        catalogs: Object.fromEntries(
          Object.entries(current.catalogs).filter(([key]) => !key.startsWith(`${providerId}:`)),
        ),
        availableModels: omitProviderEntry(current.availableModels, providerId),
      },
    };
  });
}
