import { Download, LoaderCircle, RefreshCw, X } from "lucide-react";

import { AppVersion } from "@/components/app-version";
import { Button } from "@/components/ui/button";
import {
  cancelAppUpdateDownload,
  checkForAppUpdate,
  getUpdateDownloadFailureMessage,
  getUpdateDownloadPercent,
  installAppUpdate,
  isRetryableUpdateFailure,
  openAppUpdateRelease,
  startAppUpdate,
  useAppUpdateStore,
} from "@/lib/app-update";
import { t, useLocaleStore } from "@/lib/i18n";

/** Shows update progress, offers cancellation during download, and installs verified packages. */
export function AppUpdate() {
  useLocaleStore((state) => state.locale);
  const update = useAppUpdateStore((state) => state.update);
  const downloadInProgress = update.phase === "downloading" || update.phase === "cancelling";
  const busy =
    update.phase === "checking" || update.phase === "cancelling" || update.phase === "installing";
  const tag = "tag" in update ? update.tag : null;
  const ready = update.phase === "ready";
  const failedDownload = update.phase === "available" && update.downloadFailed;
  const retryableDownloadFailure = failedDownload && isRetryableUpdateFailure(update.failureReason);
  const canStartDownload =
    (update.phase === "available" && !failedDownload) || update.phase === "cancelled";
  const installFailed = update.phase === "ready" && update.installFailed;

  let status: string | null = null;
  if (update.phase === "checking") {
    status = t("检查中");
  } else if (update.phase === "current") {
    status = t("已是最新");
  } else if (update.phase === "check-failed") {
    status = t("检查更新失败，请稍后重试。");
  } else if (failedDownload) {
    status = getUpdateDownloadFailureMessage(update.failureReason);
  } else if (update.phase === "available") {
    status = t("发现新版本 {version}", { version: update.tag });
  } else if (update.phase === "downloading") {
    const percent = getUpdateDownloadPercent(update.downloaded, update.total);
    status = percent !== null ? t("下载进度 {percent}%", { percent }) : t("下载中");
  } else if (update.phase === "cancelling") {
    status = t("正在取消下载");
  } else if (update.phase === "cancelled") {
    status = t("已取消下载");
  } else if (update.phase === "ready") {
    status = installFailed
      ? t("安装更新失败，请重试或手动下载。")
      : t("已下载新版 {version}，等待安装。", { version: update.tag });
  } else if (update.phase === "installing") {
    status = t("正在安装更新");
  }

  return (
    <div className="flex min-h-16 items-center justify-between gap-6 border-y py-4">
      <div className="min-w-0">
        <h2 className="text-sm font-medium">{t("软件更新")}</h2>
        <div className="mt-1">
          <AppVersion includeProductName />
        </div>
        {status ? (
          <p
            className={
              update.phase === "check-failed" || failedDownload || installFailed
                ? "mt-1 text-xs text-destructive"
                : "mt-1 text-xs text-muted-foreground"
            }
          >
            {status}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-w-24"
          disabled={busy || (downloadInProgress && update.downloadId === null)}
          onClick={() =>
            void (downloadInProgress
              ? cancelAppUpdateDownload()
              : retryableDownloadFailure
                ? startAppUpdate()
                : checkForAppUpdate())
          }
        >
          {busy ? (
            <LoaderCircle className="animate-spin" />
          ) : downloadInProgress ? (
            <X />
          ) : (
            <RefreshCw />
          )}
          {downloadInProgress
            ? t("取消下载")
            : update.phase === "checking"
              ? t("检查中")
              : retryableDownloadFailure
                ? t("重试")
                : t("检查更新")}
        </Button>
        {canStartDownload ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void startAppUpdate()}>
            <Download />
            {t("下载更新")}
          </Button>
        ) : null}
        {ready && tag ? (
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => void installAppUpdate(tag)}
          >
            <Download />
            {t("立即更新")}
          </Button>
        ) : null}
        {tag && (failedDownload || installFailed) ? (
          <Button
            type="button"
            size="sm"
            variant={ready ? "outline" : "default"}
            onClick={() => void openAppUpdateRelease(tag)}
          >
            <Download />
            {t("前往 GitHub 下载")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
