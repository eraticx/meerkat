import { useEffect, type FormEvent, type SetStateAction } from "react";
import { useShallow } from "zustand/react/shallow";
import { AlertCircle, Check, LoaderCircle, X } from "lucide-react";

import { MAX_PERSONALIZATION_CONTENT_BYTES } from "@meerkat/protocol";

import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { Button } from "@/components/ui/button";
import {
  getPersonalizationSettings,
  updatePersonalizationSettings,
} from "@/features/settings/api/personalization";
import { MeerkatApiError } from "@meerkat/local-client";
import { t, useLocaleStore } from "@/lib/i18n";
import { useSettingsStore } from "@/features/settings/state/settings-store";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

/** @returns The editor for the active environment's global AGENTS.md content. */
export function PersonalizationSettingsPage() {
  useLocaleStore((state) => state.locale);
  const { content, savedContent, isLoading, isSaving, isSaved, error } = useSettingsStore(
    useShallow((state) => state.personalization),
  );
  const setField = useSettingsStore((state) => state.setPersonalizationField);
  const reset = useSettingsStore((state) => state.resetPersonalization);
  const setContent = (value: string) => setField("content", value);
  const setSavedContent = (value: string) => setField("savedContent", value);
  const setIsLoading = (value: boolean) => setField("isLoading", value);
  const setIsSaving = (value: boolean) => setField("isSaving", value);
  const setIsSaved = (value: boolean) => setField("isSaved", value);
  const setError = (update: SetStateAction<string | null>) => setField("error", update);
  const contentBytes = new TextEncoder().encode(content).byteLength;
  const isTooLarge = contentBytes > MAX_PERSONALIZATION_CONTENT_BYTES;

  useEffect(() => {
    reset();
    const controller = new AbortController();
    void getPersonalizationSettings(controller.signal)
      .then((settings) => {
        setContent(settings.content);
        setSavedContent(settings.content);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(personalizationErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => {
      controller.abort();
      reset();
    };
  }, [reset]);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (isSaving || isTooLarge || content === savedContent) return;
    setError(null);
    setIsSaved(false);
    setIsSaving(true);
    try {
      const settings = await updatePersonalizationSettings({ content });
      setContent(settings.content);
      setSavedContent(settings.content);
      setIsSaved(true);
    } catch (cause) {
      setError(personalizationErrorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="flex h-full min-h-[600px] min-w-[800px] overflow-hidden bg-background text-foreground"
      data-macos-titlebar={usesMacOsTitleBarOverlay ? "" : undefined}
    >
      <SettingsSidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <header
          className="titlebar-header flex h-14 shrink-0 items-center px-4"
          data-tauri-drag-region
        >
          <h1 className="text-sm font-medium">{t("个性化")}</h1>
        </header>

        {error ? (
          <div
            role="alert"
            className="flex shrink-0 items-center gap-2 border-y border-destructive/20 bg-destructive/8 px-4 py-2 text-sm text-destructive"
          >
            <AlertCircle className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{error}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("关闭错误提示")}
              title={t("关闭")}
              onClick={() => setError(null)}
            >
              <X />
            </Button>
          </div>
        ) : null}

        <section className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          <form className="mx-auto flex h-full w-full max-w-4xl flex-col" onSubmit={submit}>
            <div className="flex h-14 shrink-0 items-center justify-between border-b">
              <div>
                <h2 className="text-sm font-medium">{t("自定义系统提示词")}</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">AGENTS.md</p>
              </div>
              <Button
                type="submit"
                disabled={isLoading || isSaving || isTooLarge || content === savedContent}
              >
                {isSaving ? <LoaderCircle className="animate-spin" /> : isSaved ? <Check /> : null}
                {isSaving ? t("保存中") : isSaved ? t("已保存") : t("保存")}
              </Button>
            </div>

            {isLoading ? (
              <div className="flex flex-1 items-center justify-center text-muted-foreground">
                <LoaderCircle
                  className="size-5 animate-spin"
                  aria-label={t("正在加载个性化设置")}
                />
              </div>
            ) : (
              <label className="flex min-h-0 flex-1 flex-col py-4">
                <span className="sr-only">{t("自定义系统提示词")}</span>
                <textarea
                  value={content}
                  spellCheck={false}
                  aria-invalid={isTooLarge}
                  className="min-h-80 flex-1 resize-none rounded-xl border border-input bg-card px-3.5 py-3 font-mono text-xs leading-5 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 aria-invalid:border-destructive aria-invalid:ring-destructive/20"
                  onChange={(event) => {
                    setContent(event.target.value);
                    setIsSaved(false);
                  }}
                />
                <div
                  className={`mt-2 text-right text-xs ${isTooLarge ? "text-destructive" : "text-muted-foreground"}`}
                >
                  {formatBytes(contentBytes)} / 32 KiB
                </div>
              </label>
            )}
          </form>
        </section>
      </main>
    </div>
  );
}

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

function personalizationErrorMessage(error: unknown): string {
  return error instanceof MeerkatApiError
    ? t(error.message)
    : t("个性化设置操作失败，请稍后重试。");
}
