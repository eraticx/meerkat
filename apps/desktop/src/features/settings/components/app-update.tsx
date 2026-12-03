import { Download, LoaderCircle, RefreshCw } from "lucide-react";

import { AppVersion } from "@/components/app-version";
import { Button } from "@/components/ui/button";
import { checkForAppUpdate, openAppUpdateRelease, useAppUpdateStore } from "@/lib/app-update";
import { t, useLocaleStore } from "@/lib/i18n";

/** Displays the shared GitHub release status and offers an explicit check or download action. */
export function AppUpdate() {
  useLocaleStore((state) => state.locale);
  const update = useAppUpdateStore((state) => state.update);
  const checking = update.phase === "checking";
  const tag = update.phase === "available" ? update.tag : null;
  const status = tag
    ? t("发现新版本 {version}", { version: tag })
    : update.phase === "current"
      ? t("已是最新")
      : update.phase === "check-failed"
        ? t("检查更新失败，请稍后重试。")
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
              update.phase === "check-failed"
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
          disabled={checking}
          onClick={() => void checkForAppUpdate()}
        >
          {checking ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
          {checking ? t("检查中") : t("检查更新")}
        </Button>
        {tag ? (
          <Button type="button" size="sm" onClick={() => void openAppUpdateRelease(tag)}>
            <Download />
            {t("前往 GitHub 下载")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
