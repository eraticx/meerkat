import { Download } from "lucide-react";

import { SidebarTooltip } from "@/features/session/components/navigation/sidebar-tooltip";
import {
  getUpdateDownloadFailureMessage,
  getUpdateDownloadPercent,
  startAppUpdate,
  useAppUpdateStore,
} from "@/lib/app-update";
import { useTranslation } from "@/lib/i18n";

/** Renders a circular progress indicator for active update downloads and transitions. */
function CircularDownloadProgress({
  percent,
  indeterminate,
}: {
  readonly percent: number | null;
  readonly indeterminate: boolean;
}) {
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const clampedPercent = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  const strokeDashoffset = indeterminate
    ? circumference * 0.72
    : circumference * (1 - clampedPercent / 100);

  return (
    <svg
      className={`size-5 shrink-0 ${indeterminate ? "animate-spin" : "-rotate-90"}`}
      viewBox="0 0 20 20"
      aria-hidden="true"
    >
      <circle
        cx="10"
        cy="10"
        r={radius}
        className="stroke-sidebar-foreground/15"
        strokeWidth="2.2"
        fill="transparent"
      />
      <circle
        cx="10"
        cy="10"
        r={radius}
        className={`stroke-primary ${indeterminate ? "" : "transition-[stroke-dashoffset] duration-200"}`}
        strokeWidth="2.2"
        strokeDasharray={circumference}
        strokeDashoffset={strokeDashoffset}
        strokeLinecap="round"
        fill="transparent"
      />
    </svg>
  );
}

/**
 * Shows the update entry next to the sidebar settings link when a newer version is available,
 * and displays circular download progress while downloading.
 */
export function SidebarAppUpdateButton() {
  const { t } = useTranslation();
  const update = useAppUpdateStore((state) => state.update);

  if (!("tag" in update)) return null;

  if (
    update.phase === "downloading" ||
    update.phase === "cancelling" ||
    update.phase === "installing"
  ) {
    const percent =
      update.phase === "downloading"
        ? getUpdateDownloadPercent(update.downloaded, update.total)
        : null;
    const indeterminate =
      update.phase !== "downloading" || percent === null || update.downloaded === 0;
    const label =
      update.phase === "cancelling"
        ? t("正在取消下载")
        : update.phase === "installing"
          ? t("正在安装更新")
          : percent !== null
            ? t("下载进度 {percent}%", { percent })
            : t("下载中");

    return (
      <SidebarTooltip
        label={label}
        trigger={
          <div
            role="progressbar"
            tabIndex={0}
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? undefined}
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-primary outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          >
            <CircularDownloadProgress percent={percent} indeterminate={indeterminate} />
          </div>
        }
      />
    );
  }

  const tooltipLabel =
    update.phase === "ready"
      ? t("已下载新版 {version}，等待安装。", { version: update.tag })
      : update.phase === "available" && update.downloadFailed
        ? getUpdateDownloadFailureMessage(update.failureReason)
        : t("发现新版本 {version}", { version: update.tag });

  return (
    <SidebarTooltip
      label={tooltipLabel}
      trigger={
        <button
          type="button"
          aria-label={tooltipLabel}
          onClick={() => void startAppUpdate()}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-primary/10 px-2 text-xs font-medium text-primary transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <Download className="size-3.5 shrink-0" />
          <span>{t("更新")}</span>
        </button>
      }
    />
  );
}
