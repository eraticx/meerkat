export const MIN_CENTER_WIDTH = 280;
export const MIN_NAV_WIDTH = 208;
export const MAX_NAV_WIDTH = 480;
export const MIN_PANEL_WIDTH = 240;
export const MAX_PANEL_WIDTH = 720;

/** Keeps the center readable while allowing either sidebar to reclaim space on wider windows. */
export function chatColumnWidths(
  layoutWidth: number,
  navPreference: number,
  panelPreference: number,
  hasPanel: boolean,
) {
  const maxNavWidth = Math.min(
    MAX_NAV_WIDTH,
    layoutWidth - MIN_CENTER_WIDTH - (hasPanel ? MIN_PANEL_WIDTH : 0),
  );
  const navWidth = Math.min(navPreference, maxNavWidth);
  const maxPanelWidth = Math.min(MAX_PANEL_WIDTH, layoutWidth - navWidth - MIN_CENTER_WIDTH);
  const panelWidth = Math.min(panelPreference, maxPanelWidth);
  return { navWidth, panelWidth, maxNavWidth, maxPanelWidth };
}
