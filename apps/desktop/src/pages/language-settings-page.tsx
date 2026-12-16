import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { type Locale, t, useLocaleStore } from "@/lib/i18n";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

/** @returns The persisted application language setting. */
export function LanguageSettingsPage() {
  const locale = useLocaleStore((state) => state.locale);
  const setLocale = useLocaleStore((state) => state.setLocale);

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
          <h1 className="text-sm font-medium">{t("语言")}</h1>
        </header>

        <section className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          <div className="mx-auto w-full max-w-3xl">
            <div className="flex min-h-20 items-center justify-between gap-8 border-y py-4">
              <div className="min-w-0">
                <label htmlFor="application-language" className="text-sm font-medium">
                  {t("应用语言")}
                </label>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {t("选择应用界面语言。")}
                </p>
              </div>
              <select
                id="application-language"
                value={locale}
                className="h-9 w-48 shrink-0 rounded-md border border-input bg-card px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20"
                onChange={(event) => setLocale(event.target.value as Locale)}
              >
                <option value="en">English</option>
                <option value="zh-CN">简体中文</option>
              </select>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
