import type { ImageRequest } from "@meerkat/protocol";
import type { ImageCreation } from "@/features/image-generation/hooks/use-image-creation";
import { t } from "@/lib/i18n";

/** 快速参数栏和更多设置共用分辨率草稿；模型不支持档位时不展示可提交控件。 */
export function ImageResolutionControl({
  creation,
  disabled,
}: {
  readonly creation: ImageCreation;
  readonly disabled: boolean;
}) {
  const resolutions = creation.selectedModel?.resolutions ?? [];
  if (!resolutions.length) return null;
  return (
    <label className="flex items-center gap-2 text-xs">
      {t("分辨率")}
      <select
        aria-label={t("分辨率")}
        value={creation.resolution ?? ""}
        disabled={disabled}
        onChange={(event) =>
          creation.setResolution(
            event.target.value ? (event.target.value as ImageRequest["resolution"]) : undefined,
          )
        }
        className="rounded-md border bg-background px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <option value="">{t("默认（1K）")}</option>
        {resolutions.map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
    </label>
  );
}
