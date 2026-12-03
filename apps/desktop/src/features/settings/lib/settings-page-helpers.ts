import type { CreateModelProviderRequest, UpdateModelProviderRequest } from "@meerkat/protocol";

import type { ModelProviderFormValues } from "@/features/settings/components/model-provider-form";
import { MeerkatApiError } from "@meerkat/local-client";
import { t } from "@/lib/i18n";

/** Converts form values, including the media service when one is selected. */
export function toCreateProviderRequest(
  values: ModelProviderFormValues,
): CreateModelProviderRequest {
  return {
    type: values.type,
    ...(values.type === "image" && values.imageProvider !== undefined
      ? { imageProvider: values.imageProvider }
      : {}),
    ...(values.type === "video" && values.videoProvider
      ? { videoProvider: values.videoProvider }
      : {}),
    name: values.name,
    credential: {
      baseURL: values.baseURL,
      ...(typeof values.apiKey === "string" ? { apiKey: values.apiKey } : {}),
    },
    enabled: values.enabled,
  };
}

/** Converts editable values into a patch. Omitted services are preserved and null clears the key. */
export function toUpdateProviderRequest(
  values: ModelProviderFormValues,
): UpdateModelProviderRequest {
  return {
    name: values.name,
    ...(values.type === "image" && values.imageProvider !== undefined
      ? { imageProvider: values.imageProvider }
      : {}),
    ...(values.type === "video" && values.videoProvider
      ? { videoProvider: values.videoProvider }
      : {}),
    credential: {
      baseURL: values.baseURL,
      ...(values.apiKey !== undefined ? { apiKey: values.apiKey } : {}),
    },
    enabled: values.enabled,
  };
}

/** Maps provider-management failures to safe Desktop copy. */
export function settingsErrorMessage(error: unknown): string {
  return error instanceof MeerkatApiError
    ? t(error.message)
    : t("模型提供商操作失败，请稍后重试。");
}

/** Removes one provider-scoped cached entry without mutating the source record. */
export function omitProviderEntry<T>(
  values: Readonly<Record<string, T>>,
  providerId: string,
): Readonly<Record<string, T>> {
  return Object.fromEntries(Object.entries(values).filter(([id]) => id !== providerId));
}
