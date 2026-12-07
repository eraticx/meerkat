import { Download, LoaderCircle, RefreshCw } from "lucide-react";

import { AppVersion } from "@/components/app-version";
import { Button } from "@/components/ui/button";
import {
  checkForAppUpdate,
  getUpdateDownloadFailureMessage,
  installAppUpdate,
  isRetryableUpdateFailure,
  openAppUpdateRelease,
  useAppUpdateStore,
} from "@/lib/app-update";
import { t, useLocaleStore } from "@/lib/i18n";

/** Displays update progress and offers installation only after the signed package is ready. */
export function AppUpdate() {
  useLocaleStore((state) => state.locale);
  const update = useAppUpdateStore((state) => state.update);
  const busy =
    update.phase === "checking" || update.phase === "downloading" || update.phase === "installing";
  const tag = "tag" in update ? update.tag : null;
  const ready = update.phase === "ready";
  const failedDownload = update.phase === "available" && update.downloadFailed;
  const retryableDownloadFailure = failedDownload && isRetryableUpdateFailure(update.failureReason);
  const installFailed = update.phase === "ready" && update.installFailed;
  const percent =
    update.phase === "downloading" && update.total && update.total > 0
      ? Math.min(100, Math.floor((update.downloaded / update.total) * 100))
      : null;
  const status =
    update.phase === "checking"
      ? t("检查中")
      : update.phase === "current"
        ? t("已是最新")
        : update.phase === "check-failed"
          ? t("检查更新失败，请稍后重试。")
          : failedDownload
            ? getUpdateDownloadFailureMessage(update.failureReason)
            : update.phase === "downloading"
              ? percent === null
                ? t("下载中")
                : t("下载进度 {percent}%", { percent })
              : update.phase === "ready"
                ? installFailed
                  ? t("安装更新失败，请重试或手动下载。")
                  : t("已下载新版 {version}，等待安装。", { version: update.tag })
                : update.phase === "installing"
                  ? t("正在安装更新")
                  : null;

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
          disabled={busy}
          onClick={() => void checkForAppUpdate()}
        >
          {busy ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
          {update.phase === "checking"
            ? t("检查中")
            : retryableDownloadFailure
              ? t("重试")
              : t("检查更新")}
        </Button>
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
