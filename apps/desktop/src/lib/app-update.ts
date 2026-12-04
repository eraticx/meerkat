import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { confirm, message } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";

import { t } from "@/lib/i18n";

type AppUpdateState =
  | { phase: "idle" | "checking" | "current" | "check-failed" }
  | { phase: "available"; tag: string; downloadFailed: boolean }
  | { phase: "downloading"; tag: string; downloaded: number; total: number | null }
  | { phase: "ready"; tag: string; installFailed?: boolean }
  | { phase: "installing"; tag: string };

interface UpdateDownloadProgress {
  readonly tag: string;
  readonly downloaded: number;
  readonly total: number | null;
}

/** Holds the update check and verified download state for the lifetime of this window. */
export const useAppUpdateStore = create<{ update: AppUpdateState }>()(() => ({
  update: { phase: "idle" },
}));

let pendingCheck: Promise<string | null> | undefined;

/** Checks for a newer stable release, downloads its signed package, and asks before installing. */
export function checkForAppUpdate(): Promise<string | null> {
  if (pendingCheck) return pendingCheck;
  if (!isTauri()) return Promise.resolve(null);

  pendingCheck = invoke<string | null>("check_update")
    .then(async (tag) => {
      if (!tag) {
        useAppUpdateStore.setState({ update: { phase: "current" } });
        return null;
      }

      useAppUpdateStore.setState({ update: { phase: "available", tag, downloadFailed: false } });
      await downloadAppUpdate(tag);
      const update = useAppUpdateStore.getState().update;
      const ready = update.phase === "ready";
      const accepted = await confirm(
        ready ? t("新版已下载，可立即更新。") : t("无法自动下载新版，可重试或手动下载。"),
        {
          title: t("发现新版本 {version}", { version: tag }),
          okLabel: ready ? t("立即更新") : t("前往 GitHub 下载"),
          cancelLabel: t("稍后再说"),
        },
      ).catch(() => false);

      if (accepted) {
        if (ready) await installAppUpdate(tag);
        else await openAppUpdateRelease(tag);
      }
      return tag;
    })
    .catch(() => {
      useAppUpdateStore.setState({ update: { phase: "check-failed" } });
      return null;
    })
    .finally(() => {
      pendingCheck = undefined;
    });

  useAppUpdateStore.setState({ update: { phase: "checking" } });
  return pendingCheck;
}

async function downloadAppUpdate(tag: string): Promise<void> {
  useAppUpdateStore.setState({
    update: { phase: "downloading", tag, downloaded: 0, total: null },
  });
  const onProgress = new Channel<UpdateDownloadProgress>();
  onProgress.onmessage = (progress) => {
    if (progress.tag !== tag) return;
    // Channel 消息与命令响应走独立通道，晚到的进度不得覆盖已完成或已失败的状态。
    if (useAppUpdateStore.getState().update.phase !== "downloading") return;
    useAppUpdateStore.setState({ update: { phase: "downloading", ...progress } });
  };

  try {
    await invoke("download_update", { tag, onProgress });
    useAppUpdateStore.setState({ update: { phase: "ready", tag } });
  } catch {
    useAppUpdateStore.setState({ update: { phase: "available", tag, downloadFailed: true } });
  }
}

/** Installs the in-memory package only after the user explicitly confirms. */
export async function installAppUpdate(tag: string): Promise<void> {
  useAppUpdateStore.setState({ update: { phase: "installing", tag } });
  try {
    await invoke("install_update", { tag });
  } catch {
    useAppUpdateStore.setState({ update: { phase: "ready", tag, installFailed: true } });
  }
}

/** Opens the supplied GitHub release tag externally and reports a launch failure to the user. */
export async function openAppUpdateRelease(tag: string): Promise<void> {
  try {
    await invoke("open_update_release", { tag });
  } catch {
    await message(t("无法打开 GitHub 下载页面。"), { kind: "error" }).catch(() => undefined);
  }
}

/** Starts the non-blocking stable update check in production desktop builds. */
export async function promptForStartupUpdate(): Promise<void> {
  if (!isTauri() || import.meta.env.MODE !== "production") return;
  await checkForAppUpdate();
}
