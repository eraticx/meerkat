import type { ModelCapability, ModelConfigurationCapability } from "@meerkat/protocol";
import { t } from "@/lib/i18n";

/** Ordered model-capability options shared by forms and summary labels. */
export const modelCapabilityOptions = [
  { value: "vision", label: "视觉" },
  { value: "tools", label: "工具" },
] as const satisfies ReadonlyArray<{ value: ModelConfigurationCapability; label: string }>;

/**
 * Formats configured model capabilities for compact settings-page display.
 *
 * @param capabilities - Capability identifiers stored on the model.
 * @returns Chinese labels in form order, or a fallback when none are selected.
 */
export function formatModelCapabilities(capabilities: readonly ModelCapability[]): string {
  const labels = [...modelCapabilityOptions, { value: "reasoning", label: "推理" } as const]
    .filter(({ value }) => capabilities.includes(value))
    .map(({ label }) => t(label));
  return labels.length > 0 ? labels.join(t("、")) : t("未设置类型");
}
