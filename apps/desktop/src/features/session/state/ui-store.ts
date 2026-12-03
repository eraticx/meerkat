import { create } from "zustand";

const MIN_SIDEBAR_WIDTH = 208;
const MAX_SIDEBAR_WIDTH = 480;
const DEFAULT_SIDEBAR_WIDTH = 256;
const STORAGE_KEY = "meerkat.chat.sidebar-width";
const MIN_RIGHT_PANEL_WIDTH = 240;
const MAX_RIGHT_PANEL_WIDTH = 720;
const DEFAULT_RIGHT_PANEL_WIDTH = 420;
const RIGHT_STORAGE_KEY = "meerkat.chat.right-panel-width";

interface UiState {
  sidebarWidth: number;
  rightPanelWidth: number;
  isSidebarResizing: boolean;
}

interface UiActions {
  setSidebarWidth: (width: number) => void;
  persistSidebarWidth: (width: number) => void;
  setSidebarResizing: (isResizing: boolean) => void;
  resetSidebarWidth: () => void;
  setRightPanelWidth: (width: number) => void;
  persistRightPanelWidth: (width: number) => void;
  resetRightPanelWidth: () => void;
}

/** Shared desktop layout state for the resizable chat navigation. */
export const useUiStore = create<UiState & UiActions>()((set) => ({
  sidebarWidth: readStoredWidth(
    STORAGE_KEY,
    DEFAULT_SIDEBAR_WIDTH,
    MIN_SIDEBAR_WIDTH,
    MAX_SIDEBAR_WIDTH,
  ),
  rightPanelWidth: readStoredWidth(
    RIGHT_STORAGE_KEY,
    DEFAULT_RIGHT_PANEL_WIDTH,
    MIN_RIGHT_PANEL_WIDTH,
    MAX_RIGHT_PANEL_WIDTH,
  ),
  isSidebarResizing: false,
  setSidebarWidth: (sidebarWidth) => set({ sidebarWidth: clampWidth(sidebarWidth) }),
  persistSidebarWidth: (sidebarWidth) =>
    window.localStorage.setItem(STORAGE_KEY, String(clampWidth(sidebarWidth))),
  setSidebarResizing: (isSidebarResizing) => set({ isSidebarResizing }),
  resetSidebarWidth: () => {
    window.localStorage.setItem(STORAGE_KEY, String(DEFAULT_SIDEBAR_WIDTH));
    set({ sidebarWidth: DEFAULT_SIDEBAR_WIDTH });
  },
  setRightPanelWidth: (rightPanelWidth) =>
    set({
      rightPanelWidth: clampWidth(rightPanelWidth, MIN_RIGHT_PANEL_WIDTH, MAX_RIGHT_PANEL_WIDTH),
    }),
  persistRightPanelWidth: (rightPanelWidth) =>
    window.localStorage.setItem(
      RIGHT_STORAGE_KEY,
      String(clampWidth(rightPanelWidth, MIN_RIGHT_PANEL_WIDTH, MAX_RIGHT_PANEL_WIDTH)),
    ),
  resetRightPanelWidth: () => {
    window.localStorage.setItem(RIGHT_STORAGE_KEY, String(DEFAULT_RIGHT_PANEL_WIDTH));
    set({ rightPanelWidth: DEFAULT_RIGHT_PANEL_WIDTH });
  },
}));

function clampWidth(width: number, min = MIN_SIDEBAR_WIDTH, max = MAX_SIDEBAR_WIDTH): number {
  return Math.min(max, Math.max(min, Math.round(width)));
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  const stored = window.localStorage.getItem(key);
  const parsed = stored === null ? Number.NaN : Number(stored);
  return Number.isFinite(parsed) ? clampWidth(parsed, min, max) : fallback;
}
