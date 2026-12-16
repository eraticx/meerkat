import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { confirm, message } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";

import { t } from "@/lib/i18n";

export type UpdateDownloadFailureReason =
  "not-configured" | "package-unavailable" | "verification-failed" | "download-failed";

export type AppUpdateState =
  | { phase: "idle" | "checking" | "current" | "check-failed" }
  | { phase: "cancelled"; tag: string }
  | {
      phase: "available";
      tag: string;
      downloadFailed: boolean;
      failureReason?: UpdateDownloadFailureReason;
    }
  | {
      phase: "downloading" | "cancelling";
      tag: string;
      downloadId: number | null;
      downloaded: number;
      total: number | null;
    }
  | { phase: "ready"; tag: string; installFailed?: boolean }
  | { phase: "installing"; tag: string };

interface UpdateDownloadProgress {
  readonly tag: string;
  readonly downloaded: number;
  readonly total: number | null;
}

const VALID_FAILURE_REASONS: ReadonlySet<string> = new Set<UpdateDownloadFailureReason>([
  "not-configured",
  "package-unavailable",
  "verification-failed",
  "download-failed",
]);

/** Maps a structured download failure reason to its localized user-facing message. */
export function getUpdateDownloadFailureMessage(
  reason: UpdateDownloadFailureReason | undefined,
): string {
  switch (reason) {
    case "not-configured":
      return t("当前版本未启用自动更新，请前往 GitHub 手动下载。");
    case "package-unavailable":
      return t("此版本未提供当前系统的自动更新包，请前往 GitHub 手动下载。");
    case "verification-failed":
      return t("新版更新包校验失败，可重试或前往 GitHub 手动下载。");
    default:
      return t("无法自动下载新版，可重试或手动下载。");
  }
}

/** @returns Whether retrying automatic download can succeed without a different build or release. */
export function isRetryableUpdateFailure(reason: UpdateDownloadFailureReason | undefined): boolean {
  return reason !== "not-configured" && reason !== "package-unavailable";
}

/**
 * Computes the integer download progress percentage when total size is known.
 *
 * @param downloaded Bytes downloaded so far.
 * @param total Expected total package size in bytes, or null when unknown.
 * @returns Progress percentage clamped to 0–100, or null when indeterminate.
 */
export function getUpdateDownloadPercent(downloaded: number, total: number | null): number | null {
  if (total === null || total <= 0) return null;
  return Math.min(100, Math.max(0, Math.floor((downloaded / total) * 100)));
}

function parseDownloadError(error: unknown): {
  reason: UpdateDownloadFailureReason;
  detail: string;
} {
  if (typeof error === "object" && error !== null) {
    const record = error as { code?: unknown; message?: unknown };
    const reason =
      typeof record.code === "string" && VALID_FAILURE_REASONS.has(record.code)
        ? (record.code as UpdateDownloadFailureReason)
        : "download-failed";
    const detail = typeof record.message === "string" ? record.message : String(error);
    return { reason, detail };
  }
  return {
    reason: "download-failed",
    detail: error instanceof Error ? error.message : String(error),
  };
}

/** Holds the update check and verified download state for the lifetime of this window. */
export const useAppUpdateStore = create<{ update: AppUpdateState }>()(() => ({
  update: { phase: "idle" },
}));

let pendingCheck: Promise<string | null> | undefined;
let pendingUpdateAction: Promise<void> | undefined;

/**
 * Checks for a newer stable release without starting the package download automatically.
 *
 * @returns The newer release tag when available, or null when up to date or unavailable.
 */
export function checkForAppUpdate(): Promise<string | null> {
  if (pendingCheck) return pendingCheck;
  if (!isTauri()) return Promise.resolve(null);

  const current = useAppUpdateStore.getState().update;
  if (
    pendingUpdateAction ||
    current.phase === "downloading" ||
    current.phase === "cancelling" ||
    current.phase === "installing"
  ) {
    return Promise.resolve("tag" in current ? current.tag : null);
  }
  const previousReadyTag = current.phase === "ready" ? current.tag : null;

  pendingCheck = invoke<string | null>("check_update")
    .then((tag) => {
      if (!tag) {
        useAppUpdateStore.setState({ update: { phase: "current" } });
        return null;
      }
      if (tag === previousReadyTag) {
        useAppUpdateStore.setState({ update: { phase: "ready", tag } });
        return tag;
      }
      useAppUpdateStore.setState({ update: { phase: "available", tag, downloadFailed: false } });
      return tag;
    })
    .catch((error: unknown) => {
      console.error("[meerkat] Update check failed:", error);
      useAppUpdateStore.setState({ update: { phase: "check-failed" } });
      return null;
    })
    .finally(() => {
      pendingCheck = undefined;
    });

  useAppUpdateStore.setState({ update: { phase: "checking" } });
  return pendingCheck;
}

/**
 * Downloads the available release package when needed and prompts the user to install or fall back.
 *
 * Concurrent calls while a download or confirmation prompt is already active reuse the same task.
 */
export function startAppUpdate(): Promise<void> {
  if (pendingUpdateAction) return pendingUpdateAction;
  if (!isTauri()) return Promise.resolve();

  const { update } = useAppUpdateStore.getState();
  if (update.phase !== "available" && update.phase !== "cancelled" && update.phase !== "ready") {
    return Promise.resolve();
  }

  const tag = update.tag;
  const needsDownload =
    update.phase === "cancelled" ||
    (update.phase === "available" &&
      (!update.downloadFailed || isRetryableUpdateFailure(update.failureReason)));

  pendingUpdateAction = (async () => {
    if (needsDownload) {
      const showPrompt = await downloadAppUpdate(tag);
      if (!showPrompt) return;
    }
    await promptAppUpdateResult(tag);
  })().finally(() => {
    pendingUpdateAction = undefined;
  });

  return pendingUpdateAction;
}

/** Prompts the user to install a verified package or open the GitHub release on failure. */
async function promptAppUpdateResult(tag: string): Promise<void> {
  const update = useAppUpdateStore.getState().update;
  const ready = update.phase === "ready" && update.tag === tag;
  const failureReason =
    update.phase === "available" && update.tag === tag ? update.failureReason : undefined;
  const accepted = await confirm(
    ready ? t("新版已下载，可立即更新。") : getUpdateDownloadFailureMessage(failureReason),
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
}

/** Downloads the checked release and returns whether to show the follow-up dialog. */
async function downloadAppUpdate(tag: string): Promise<boolean> {
  useAppUpdateStore.setState({
    update: { phase: "downloading", tag, downloadId: null, downloaded: 0, total: null },
  });
  const onProgress = new Channel<UpdateDownloadProgress>();
  onProgress.onmessage = (progress) => {
    if (progress.tag !== tag || useAppUpdateStore.getState().update.phase !== "downloading") return;
    useAppUpdateStore.setState({
      update: { phase: "downloading", downloadId: onProgress.id, ...progress },
    });
  };

  let outcome: AppUpdateState;
  try {
    await invoke("download_update", { tag, onProgress });
    outcome = { phase: "ready", tag };
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "cancelled"
    ) {
      outcome = { phase: "cancelled", tag };
    } else {
      const { reason, detail } = parseDownloadError(error);
      console.error(`[meerkat] Update download failed (${tag}, ${reason}):`, detail);
      outcome = { phase: "available", tag, downloadFailed: true, failureReason: reason };
    }
  } finally {
    // Channel 消息可能晚于命令响应到达，也可能跨到同一版本的下一次下载。
    onProgress.onmessage = () => undefined;
  }

  const cancelling = useAppUpdateStore.getState().update.phase === "cancelling";
  useAppUpdateStore.setState({ update: outcome });
  return !cancelling && outcome.phase !== "cancelled";
}

/** Signals the active native download. Its response determines the final state. */
export async function cancelAppUpdateDownload(): Promise<void> {
  const { update } = useAppUpdateStore.getState();
  if (update.phase !== "downloading" || update.downloadId === null) return;

  useAppUpdateStore.setState({ update: { ...update, phase: "cancelling" } });
  try {
    await invoke("cancel_update_download", { downloadId: update.downloadId });
  } catch (error: unknown) {
    console.error("[meerkat] Cancel update download failed:", error);
    const current = useAppUpdateStore.getState().update;
    if (current.phase === "cancelling" && current.downloadId === update.downloadId) {
      useAppUpdateStore.setState({ update });
    }
  }
}

/** Installs the verified temporary package only after the user explicitly confirms. */
export async function installAppUpdate(tag: string): Promise<void> {
  useAppUpdateStore.setState({ update: { phase: "installing", tag } });
  try {
    await invoke("install_update", { tag });
  } catch (error: unknown) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
    console.error(`[meerkat] Update install failed (${tag}):`, code);
    if (code === "verification-failed" || code === "download-failed") {
      useAppUpdateStore.setState({
        update: { phase: "available", tag, downloadFailed: true, failureReason: code },
      });
    } else {
      useAppUpdateStore.setState({ update: { phase: "ready", tag, installFailed: true } });
    }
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
