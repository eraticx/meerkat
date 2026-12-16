import { useEffect } from "react";

import { applyResolvedTheme, resolveTheme, THEME_STORAGE_KEY, useThemeStore } from "@/lib/theme";

interface ThemeProviderProps {
  readonly children: React.ReactNode;
}

/**
 * 监听系统外观变化与跨窗口主题偏好变更，保持根节点主题状态实时同步。
 */
export function ThemeProvider({ children }: ThemeProviderProps) {
  const mode = useThemeStore((state) => state.mode);
  const syncFromEnvironment = useThemeStore((state) => state.syncFromEnvironment);

  useEffect(() => {
    applyResolvedTheme(resolveTheme(mode));
  }, [mode]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleMediaChange = () => {
      syncFromEnvironment();
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === THEME_STORAGE_KEY) {
        syncFromEnvironment();
      }
    };

    mediaQuery.addEventListener("change", handleMediaChange);
    window.addEventListener("storage", handleStorage);
    return () => {
      mediaQuery.removeEventListener("change", handleMediaChange);
      window.removeEventListener("storage", handleStorage);
    };
  }, [syncFromEnvironment]);

  return children;
}
