import { useSearchParams } from "react-router";

import { AppUpdate } from "@/features/settings/components/app-update";
import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { t, useLocaleStore } from "@/lib/i18n";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

/** @returns The application information and software update settings. */
export function AboutSettingsPage() {
  useLocaleStore((state) => state.locale);
  const [searchParams] = useSearchParams();
  const checkRequest = searchParams.get("check") ?? "about";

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
          <h1 className="text-sm font-medium">{t("关于")}</h1>
        </header>
        <section className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          <div className="mx-auto w-full max-w-3xl">
            <AppUpdate key={checkRequest} />
          </div>
        </section>
      </main>
    </div>
  );
}
