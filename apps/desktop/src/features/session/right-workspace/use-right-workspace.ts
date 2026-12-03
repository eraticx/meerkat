import { useCallback, useEffect, useRef, useState } from "react";

import { rightWorkspacePages } from "./registry";
import type {
  RightTabRequest,
  RightWorkspaceContext,
  RightWorkspaceTab,
  TabCloseGuard,
} from "./types";

interface WorkspaceState {
  readonly tabs: readonly RightWorkspaceTab[];
  readonly activeId: string | null;
  readonly visible: boolean;
}

function validTabs(tabs: readonly RightWorkspaceTab[], context: RightWorkspaceContext) {
  return tabs.filter(
    (tab) => rightWorkspacePages[tab.request.kind].isValid?.(tab.request, context) !== false,
  );
}

function removeTab(state: WorkspaceState, id: string): WorkspaceState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  const activeId =
    state.activeId === id ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null) : state.activeId;
  return { tabs, activeId, visible: state.visible && tabs.length > 0 };
}

/**
 * Manages generic Tab identity and lifecycle, not page data.
 * Open requests share registered reuse rules; explicit close checks guards, context invalidation preserves page drafts.
 */
export function useRightWorkspace(context: RightWorkspaceContext) {
  const [state, setState] = useState<WorkspaceState>({ tabs: [], activeId: null, visible: false });
  const guards = useRef(new Map<string, TabCloseGuard>());
  const tabs = validTabs(state.tabs, context);
  const activeId = tabs.some((tab) => tab.id === state.activeId)
    ? state.activeId
    : (tabs.at(-1)?.id ?? null);

  useEffect(() => {
    setState((current) => {
      const next = validTabs(current.tabs, context);
      if (next.length === current.tabs.length) return current;
      const ids = new Set(next.map((tab) => tab.id));
      for (const id of guards.current.keys()) if (!ids.has(id)) guards.current.delete(id);
      return {
        tabs: next,
        activeId: ids.has(current.activeId ?? "") ? current.activeId : (next.at(-1)?.id ?? null),
        visible: current.visible && next.length > 0,
      };
    });
  }, [context]);

  const openTab = useCallback(
    (request: RightTabRequest, replaceId?: string) => {
      const definition = rightWorkspacePages[request.kind];
      if (definition.unavailable?.(context) || definition.isValid?.(request, context) === false)
        return;
      if (replaceId && guards.current.get(replaceId)?.() === false) return;
      const id = crypto.randomUUID();
      setState((current) => {
        const available = validTabs(current.tabs, context);
        const reuseKey = definition.reuseKey?.(request);
        const existing =
          reuseKey === undefined
            ? undefined
            : available.find(
                (tab) =>
                  tab.request.kind === request.kind &&
                  rightWorkspacePages[tab.request.kind].reuseKey?.(tab.request) === reuseKey,
              );
        if (existing) {
          return {
            tabs: available
              .filter((tab) => tab.id !== replaceId || tab.id === existing.id)
              .map((tab) => (tab.id === existing.id ? { ...tab, request } : tab)),
            activeId: existing.id,
            visible: true,
          };
        }
        const tab = { id, request };
        return {
          tabs:
            replaceId && available.some((item) => item.id === replaceId)
              ? available.map((item) => (item.id === replaceId ? tab : item))
              : [...available, tab],
          activeId: id,
          visible: true,
        };
      });
    },
    [context],
  );

  const completeTab = useCallback((id: string) => {
    guards.current.delete(id);
    setState((current) => removeTab(current, id));
  }, []);
  const closeTab = useCallback(
    (id: string): boolean => {
      if (guards.current.get(id)?.() === false) return false;
      completeTab(id);
      return true;
    },
    [completeTab],
  );
  const registerCloseGuard = useCallback((id: string, guard: TabCloseGuard) => {
    guards.current.set(id, guard);
    return () => {
      if (guards.current.get(id) === guard) guards.current.delete(id);
    };
  }, []);
  const setTitle = useCallback((id: string, title: string) => {
    setState((current) =>
      current.tabs.some((tab) => tab.id === id && tab.title !== title)
        ? { ...current, tabs: current.tabs.map((tab) => (tab.id === id ? { ...tab, title } : tab)) }
        : current,
    );
  }, []);
  const activateTab = useCallback((id: string) => {
    setState((current) =>
      current.tabs.some((tab) => tab.id === id)
        ? { ...current, activeId: id, visible: true }
        : current,
    );
  }, []);
  const hide = useCallback(() => setState((current) => ({ ...current, visible: false })), []);
  const toggle = () => {
    if (state.visible && tabs.length) hide();
    else if (tabs.length) setState((current) => ({ ...current, visible: true }));
    else openTab({ kind: "new" });
  };

  return {
    tabs,
    activeId,
    visible: state.visible && tabs.length > 0,
    openTab,
    activateTab,
    closeTab,
    completeTab,
    registerCloseGuard,
    setTitle,
    hide,
    toggle,
  };
}

export type RightWorkspaceController = ReturnType<typeof useRightWorkspace>;
