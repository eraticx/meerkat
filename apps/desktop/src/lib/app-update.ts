import { invoke, isTauri } from "@tauri-apps/api/core";
import { confirm, message } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";

import { t } from "@/lib/i18n";

type AppUpdateState =
  { phase: "idle" | "checking" | "current" | "check-failed" } | { phase: "available"; tag: string };

/** Holds the last update check result across routes for the lifetime of this window. */
export const useAppUpdateStore = create<{ update: AppUpdateState }>()(() => ({
  update: { phase: "idle" },
}));

let pendingCheck: Promise<string | null> | undefined;

/** Shares any in-flight check; returns the newer tag or null and records failures for Settings. */
export function checkForAppUpdate(): Promise<string | null> {
  if (pendingCheck) return pendingCheck;

  pendingCheck = invoke<string | null>("check_update")
    .then(
      (tag) => {
        useAppUpdateStore.setState({
          update: tag ? { phase: "available", tag } : { phase: "current" },
        });
        return tag;
      },
      () => {
        useAppUpdateStore.setState({ update: { phase: "check-failed" } });
        return null;
      },
    )
    .finally(() => {
      pendingCheck = undefined;
    });
  useAppUpdateStore.setState({ update: { phase: "checking" } });
  return pendingCheck;
}

/** Opens the supplied GitHub release tag externally and reports a launch failure to the user. */
export async function openAppUpdateRelease(tag: string): Promise<void> {
  try {
    await invoke("open_update_release", { tag });
  } catch {
    await message(t("无法打开 GitHub 下载页面。"), { kind: "error" }).catch(() => undefined);
  }
}

/** Called once by the desktop entry point; only a newer stable release opens a prompt. */
export async function promptForStartupUpdate(): Promise<void> {
  if (!isTauri() || import.meta.env.MODE !== "production") return;

  const tag = await checkForAppUpdate();
  if (!tag) return;

  const shouldDownload = await confirm(t("可前往 GitHub 下载并手动安装新版。"), {
    title: t("发现新版本 {version}", { version: tag }),
    okLabel: t("前往 GitHub 下载"),
    cancelLabel: t("稍后再说"),
  }).catch(() => false);
  if (shouldDownload) await openAppUpdateRelease(tag);
}
