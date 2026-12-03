import { MeerkatApiError } from "@meerkat/local-client";
import { t } from "@/lib/i18n";

/**
 * Converts internal API failures into safe workspace-facing messages.
 *
 * @param error - Unknown failure raised by an API or stream operation.
 * @returns A public API message or diagnostic exception message when available, otherwise a stable fallback.
 */
export function chatWorkspaceErrorMessage(error: unknown): string {
  if (error instanceof MeerkatApiError) {
    return t(error.message);
  }
  if (typeof error === "string" && error.trim()) {
    return `${t("操作失败：")}${error.trim()}`;
  }
  if (error instanceof Error && error.message.trim()) {
    return `${t("操作失败：")}${error.message.trim()}`;
  }
  return t("操作失败，请稍后重试。");
}
