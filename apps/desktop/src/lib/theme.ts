import { create } from "zustand";

/** 用户可配置的主题模式。 */
export type ThemeMode = "light" | "dark" | "system";

/** 实际渲染生效的主题极性。 */
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "meerkat.desktop.theme";

/** 与 styles.css 中 --background 对应的窗口 theme-color，避免冷启动或标题栏色差。 */
export const THEME_COLORS: Readonly<Record<ResolvedTheme, string>> = {
  light: "#fcfbfa",
  dark: "#121211",
};

const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

/** 判断字符串是否为受支持的主题模式。 */
export function isThemeMode(value: string | null | undefined): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

/** 读取持久化主题偏好；未设置或存储不可用时回退为跟随系统。 */
export function readStoredThemeMode(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeMode(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

/** 查询当前操作系统是否处于深色外观。 */
export function getSystemTheme(): ResolvedTheme {
  try {
    return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

/** 根据用户偏好与系统外观计算当前生效主题。 */
export function resolveTheme(
  mode: ThemeMode,
  systemTheme: ResolvedTheme = getSystemTheme(),
): ResolvedTheme {
  return mode === "system" ? systemTheme : mode;
}

/** 将生效主题同步到根元素 class 与 theme-color 元标签。 */
export function applyResolvedTheme(resolvedTheme: ResolvedTheme): void {
  const root = document.documentElement;
  root.classList.toggle("dark", resolvedTheme === "dark");
  root.dataset["theme"] = resolvedTheme;
  const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeColorMeta) {
    themeColorMeta.content = THEME_COLORS[resolvedTheme];
  }
}

interface ThemeStoreState {
  readonly mode: ThemeMode;
  readonly resolvedTheme: ResolvedTheme;
  readonly setMode: (mode: ThemeMode) => void;
  readonly syncFromEnvironment: () => void;
}

const initialMode = readStoredThemeMode();
const initialResolvedTheme = resolveTheme(initialMode);
applyResolvedTheme(initialResolvedTheme);

/**
 * 桌面端主题状态仓库，负责持久化模式选择并同步 DOM 主题极性。
 */
export const useThemeStore = create<ThemeStoreState>((set, get) => ({
  mode: initialMode,
  resolvedTheme: initialResolvedTheme,
  setMode: (mode) => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // 忽略受限存储环境下的写入异常，仍保留当前会话内切换效果。
    }
    const resolvedTheme = resolveTheme(mode);
    applyResolvedTheme(resolvedTheme);
    set({ mode, resolvedTheme });
  },
  syncFromEnvironment: () => {
    const mode = readStoredThemeMode();
    const resolvedTheme = resolveTheme(mode);
    applyResolvedTheme(resolvedTheme);
    if (get().mode !== mode || get().resolvedTheme !== resolvedTheme) {
      set({ mode, resolvedTheme });
    }
  },
}));
