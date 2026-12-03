import { useCallback, useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { CircleCheck, Download, LoaderCircle, RefreshCw, RotateCcw } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { type DownloadEvent, Update } from "@tauri-apps/plugin-updater";

import { AppVersion } from "@/components/app-version";
import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";
import { useSettingsStore, type UpdatePhase } from "@/features/settings/state/settings-store";

interface UpdateMetadata {
  readonly rid: number;
  readonly currentVersion: string;
  readonly version: string;
  readonly date?: string;
  readonly body?: string;
  readonly rawJson: Record<string, unknown>;
}

/**
 * Renders the software update setting and checks the configured endpoint on mount.
 *
 * @returns The version label and an update action when a newer signed build exists.
 */
export function AppUpdate() {
  useLocaleStore((state) => state.locale);
  const { phase, updateVersion, progress, error } = useSettingsStore(
    useShallow((state) => state.appUpdate),
  );
  const setField = useSettingsStore((state) => state.setAppUpdateField);
  const reset = useSettingsStore((state) => state.resetAppUpdate);
  const setPhase = (value: UpdatePhase) => setField("phase", value);
  const setUpdateVersion = (value: string | null) => setField("updateVersion", value);
  const setProgress = (value: number | null) => setField("progress", value);
  const setError = (value: string | null) => setField("error", value);
  const activeRef = useRef(true);
  const checkRequestRef = useRef(0);
  const installStartedRef = useRef(false);
  const updateRef = useRef<Update | null>(null);

  /** Checks for an update and optionally surfaces connection or configuration failures. */
  const checkForUpdate = useCallback(async (showFailure: boolean) => {
    const requestId = ++checkRequestRef.current;
    const previousUpdate = updateRef.current;
    updateRef.current = null;
    void previousUpdate?.close();
    setUpdateVersion(null);
    setError(null);
    setPhase("checking");

    try {
      const metadata = await invoke<UpdateMetadata | null>("check_update", {
        timeout: 10_000,
      });
      const foundUpdate = metadata ? new Update(metadata) : null;
      if (!activeRef.current || requestId !== checkRequestRef.current) {
        void foundUpdate?.close();
        return;
      }
      updateRef.current = foundUpdate;
      setUpdateVersion(foundUpdate?.version ?? null);
      setPhase(foundUpdate ? "available" : "current");
    } catch (cause) {
      if (activeRef.current && requestId === checkRequestRef.current) {
        if (showFailure) setError(updateErrorMessage(cause));
        setPhase(showFailure ? "check-failed" : "idle");
      }
    }
  }, []);

  useEffect(() => {
    activeRef.current = true;
    reset();
    void checkForUpdate(false);

    return () => {
      activeRef.current = false;
      checkRequestRef.current += 1;
      if (!installStartedRef.current) void updateRef.current?.close();
      updateRef.current = null;
      reset();
    };
  }, [checkForUpdate, reset]);

  const installUpdate = async () => {
    const update = updateRef.current;
    if (!update || (phase !== "available" && phase !== "install-failed")) return;

    let downloadedBytes = 0;
    let totalBytes: number | null = null;
    installStartedRef.current = true;
    setProgress(null);
    setError(null);
    setPhase("downloading");
    try {
      await update.downloadAndInstall((event: DownloadEvent) => {
        if (!activeRef.current) return;
        if (event.event === "Started") {
          totalBytes = event.data.contentLength ?? null;
          setProgress(totalBytes ? 0 : null);
        } else if (event.event === "Progress") {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes) {
            setProgress(Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)));
          }
        } else {
          setProgress(100);
          setPhase("installing");
        }
      });
      await relaunch();
    } catch (cause) {
      installStartedRef.current = false;
      if (activeRef.current) {
        setError(updateErrorMessage(cause));
        setPhase("install-failed");
      } else {
        void update.close();
      }
    }
  };

  const button =
    phase === "available" || phase === "install-failed" ? (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="min-w-24"
        title={
          phase === "install-failed"
            ? `${t("更新失败")}，${t("重新尝试")}`
            : `${t("更新至")} v${updateVersion ?? ""}`
        }
        onClick={() => void installUpdate()}
      >
        {phase === "install-failed" ? <RotateCcw /> : <Download />}
        {phase === "install-failed" ? t("重试") : t("更新")}
      </Button>
    ) : phase === "downloading" || phase === "installing" ? (
      <Button type="button" size="sm" variant="outline" className="min-w-24" disabled>
        <LoaderCircle className="animate-spin" />
        {phase === "installing" ? t("安装中") : progress === null ? t("下载中") : `${progress}%`}
      </Button>
    ) : phase === "checking" ? (
      <Button type="button" size="sm" variant="outline" className="min-w-24" disabled>
        <LoaderCircle className="animate-spin" />
        {t("检查中")}
      </Button>
    ) : (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="min-w-24"
        title={
          phase === "current"
            ? t("已是最新版本，点击重新检查")
            : phase === "check-failed"
              ? `${t("检查更新失败")}，${t("重新尝试")}`
              : t("检查是否有新版本")
        }
        onClick={() => void checkForUpdate(true)}
      >
        {phase === "current" ? (
          <CircleCheck />
        ) : phase === "check-failed" ? (
          <RotateCcw />
        ) : (
          <RefreshCw />
        )}
        {phase === "current" ? t("已是最新") : phase === "check-failed" ? t("重试") : t("检查更新")}
      </Button>
    );

  return (
    <div className="flex min-h-16 items-center justify-between gap-6 border-y py-4">
      <div className="min-w-0">
        <h2 className="text-sm font-medium">{t("软件更新")}</h2>
        <div className="mt-1">
          <AppVersion includeProductName />
        </div>
        {error ? <p className="mt-1 max-w-lg text-xs text-destructive">{error}</p> : null}
      </div>
      {button}
    </div>
  );
}

/** @returns A concise updater failure message safe to display in settings. */
function updateErrorMessage(cause: unknown): string {
  return typeof cause === "string"
    ? cause
    : cause instanceof Error
      ? cause.message
      : t("检查更新失败，请稍后重试。");
}
