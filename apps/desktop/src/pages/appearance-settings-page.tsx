import { Check, Monitor, Moon, Sun, type LucideIcon } from "lucide-react";

import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { t, useLocaleStore } from "@/lib/i18n";
import { type ThemeMode, useThemeStore } from "@/lib/theme";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

interface ThemeOption {
  readonly value: ThemeMode;
  readonly label: string;
  readonly description: string;
  readonly icon: LucideIcon;
  readonly preview: "system" | "light" | "dark";
}

const THEME_OPTIONS: readonly ThemeOption[] = [
  {
    value: "system",
    label: "跟随系统",
    description: "自动匹配操作系统当前的浅色或深色外观。",
    icon: Monitor,
    preview: "system",
  },
  {
    value: "light",
    label: "浅色",
    description: "柔和微暖中性底色，适合明亮环境与长时间阅读。",
    icon: Sun,
    preview: "light",
  },
  {
    value: "dark",
    label: "深色",
    description: "低饱和深炭灰层级，降低暗光环境下的视觉疲劳。",
    icon: Moon,
    preview: "dark",
  },
];

/**
 * 渲染外观选项内的静态示意缩略图，直观呈现浅色、深色与双拼系统模式。
 */
function ThemePreviewSwatch({ variant }: { readonly variant: ThemeOption["preview"] }) {
  if (variant === "system") {
    return (
      <div
        aria-hidden="true"
        className="relative grid h-20 w-full grid-cols-2 overflow-hidden rounded-lg border border-border/80"
      >
        <div className="flex bg-[#f5f3f0] p-2">
          <div className="w-5 shrink-0 space-y-1.5 pr-1.5">
            <span className="block h-1.5 w-full rounded-full bg-[#dad5cf]" />
            <span className="block h-1.5 w-3/4 rounded-full bg-[#e6dfd6]" />
            <span className="block h-1.5 w-2/3 rounded-full bg-[#e2ded9]" />
          </div>
          <div className="flex flex-1 flex-col justify-between rounded-md border border-[#e7e4df] bg-[#fcfbfa] p-1.5">
            <div className="space-y-1">
              <span className="block h-1.5 w-3/4 rounded-full bg-[#2b2927]/80" />
              <span className="block h-1.5 w-1/2 rounded-full bg-[#2b2927]/20" />
            </div>
            <div className="flex items-center justify-between rounded border border-[#e7e4df] bg-white px-1.5 py-1">
              <span className="h-1 w-6 rounded-full bg-[#2b2927]/20" />
              <span className="size-2 rounded-full bg-[#c97a2b]" />
            </div>
          </div>
        </div>
        <div className="flex bg-[#1b1a19] p-2">
          <div className="w-5 shrink-0 space-y-1.5 pr-1.5">
            <span className="block h-1.5 w-full rounded-full bg-[#33312e]" />
            <span className="block h-1.5 w-3/4 rounded-full bg-[#3e3730]" />
            <span className="block h-1.5 w-2/3 rounded-full bg-[#2c2a28]" />
          </div>
          <div className="flex flex-1 flex-col justify-between rounded-md border border-white/10 bg-[#141312] p-1.5">
            <div className="space-y-1">
              <span className="block h-1.5 w-3/4 rounded-full bg-[#f0ede9]/85" />
              <span className="block h-1.5 w-1/2 rounded-full bg-[#f0ede9]/25" />
            </div>
            <div className="flex items-center justify-between rounded border border-white/10 bg-[#201f1e] px-1.5 py-1">
              <span className="h-1 w-6 rounded-full bg-[#f0ede9]/25" />
              <span className="size-2 rounded-full bg-[#e39b4f]" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const isDark = variant === "dark";
  return (
    <div
      aria-hidden="true"
      className={`flex h-20 w-full overflow-hidden rounded-lg border p-2 ${
        isDark ? "border-white/10 bg-[#1b1a19]" : "border-[#e7e4df] bg-[#f5f3f0]"
      }`}
    >
      <div className="w-9 shrink-0 space-y-1.5 pr-2">
        <span
          className={`block h-1.5 w-full rounded-full ${isDark ? "bg-[#33312e]" : "bg-[#dad5cf]"}`}
        />
        <span className={`block h-2 w-full rounded ${isDark ? "bg-[#3e3730]" : "bg-[#eae3d9]"}`} />
        <span
          className={`block h-1.5 w-3/4 rounded-full ${isDark ? "bg-[#2c2a28]" : "bg-[#e2ded9]"}`}
        />
      </div>
      <div
        className={`flex flex-1 flex-col justify-between rounded-md border p-2 ${
          isDark ? "border-white/10 bg-[#141312]" : "border-[#e7e4df] bg-[#fcfbfa]"
        }`}
      >
        <div className="space-y-1.5">
          <span
            className={`block h-1.5 w-2/3 rounded-full ${isDark ? "bg-[#f0ede9]/85" : "bg-[#2b2927]/80"}`}
          />
          <span
            className={`block h-1.5 w-1/2 rounded-full ${isDark ? "bg-[#f0ede9]/25" : "bg-[#2b2927]/20"}`}
          />
        </div>
        <div
          className={`flex items-center justify-between rounded border px-2 py-1 ${
            isDark ? "border-white/10 bg-[#201f1e]" : "border-[#e7e4df] bg-white"
          }`}
        >
          <span
            className={`h-1.5 w-10 rounded-full ${isDark ? "bg-[#f0ede9]/25" : "bg-[#2b2927]/20"}`}
          />
          <span className={`size-2.5 rounded-full ${isDark ? "bg-[#e39b4f]" : "bg-[#c97a2b]"}`} />
        </div>
      </div>
    </div>
  );
}

/**
 * 渲染桌面端外观设置页，支持在浅色、深色与跟随系统之间即时切换。
 *
 * @returns 外观设置页面节点。
 */
export function AppearanceSettingsPage() {
  useLocaleStore((state) => state.locale);
  const mode = useThemeStore((state) => state.mode);
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const setMode = useThemeStore((state) => state.setMode);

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
          <h1 className="text-sm font-medium">{t("外观")}</h1>
        </header>

        <section className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
          <div className="mx-auto w-full max-w-3xl space-y-6">
            <div className="border-y py-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-sm font-medium">{t("主题模式")}</h2>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {t("选择应用界面的明暗外观，支持跟随操作系统自动切换。")}
                  </p>
                </div>
                {mode === "system" ? (
                  <span className="rounded-full border border-border/80 bg-surface-subtle px-2.5 py-0.5 text-xs text-muted-foreground">
                    {t("当前生效：{theme}", {
                      theme: t(resolvedTheme === "dark" ? "深色" : "浅色"),
                    })}
                  </span>
                ) : null}
              </div>

              <div
                role="radiogroup"
                aria-label={t("主题模式")}
                className="mt-4 grid grid-cols-3 gap-3"
              >
                {THEME_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  const selected = mode === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setMode(option.value)}
                      className={`group flex flex-col gap-3 rounded-xl border p-3 text-left transition-all outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25 ${
                        selected
                          ? "border-brand/70 bg-card shadow-xs ring-1 ring-brand/25"
                          : "border-border/80 bg-card/70 hover:border-border hover:bg-card"
                      }`}
                    >
                      <ThemePreviewSwatch variant={option.preview} />
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                            <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                            <span>{t(option.label)}</span>
                          </div>
                          <p className="mt-1 text-xs leading-4.5 text-muted-foreground">
                            {t(option.description)}
                          </p>
                        </div>
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                            selected
                              ? "border-brand bg-brand text-brand-foreground"
                              : "border-input bg-transparent"
                          }`}
                        >
                          {selected ? <Check className="size-2.5 stroke-[3]" /> : null}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
