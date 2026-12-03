import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate, useNavigationType, type NavigationType } from "react-router";

interface NavigationHistory {
  readonly keys: readonly string[];
  readonly index: number;
}

/** 返回 false 可取消标题栏导航；注册仅在当前页面挂载期间有效。 */
type LeaveGuard = () => boolean;

/** 当前应用挂载期间的页面历史与标题栏导航操作，不包含聊天页内的会话切换。 */
interface AppNavigation {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly goBack: () => void;
  readonly goForward: () => void;
  readonly registerLeaveGuard: (guard: LeaveGuard) => () => void;
}

const NavigationContext = createContext<AppNavigation | null>(null);

/**
 * 根据真实路由条目标识更新历史；相同 URL 的不同 PUSH 仍占用独立位置。
 * 未知 POP 表示越过了本次挂载的记录边界，从当前位置重新开始记录。
 */
function recordNavigation(
  history: NavigationHistory,
  key: string,
  navigationType: NavigationType,
): NavigationHistory {
  if (navigationType === "PUSH") {
    const keys = [...history.keys.slice(0, history.index + 1), key];
    return { keys, index: keys.length - 1 };
  }
  if (navigationType === "REPLACE") {
    const keys = [...history.keys];
    keys[history.index] = key;
    return { keys, index: history.index };
  }
  const index = history.keys.indexOf(key);
  return index === -1 ? { keys: [key], index: 0 } : { ...history, index };
}

/**
 * 在 HashRouter 内维护当前挂载期间的页面历史，刷新后以当前页为起点。
 * children 应包含页面的 Suspense 边界，保证懒加载不会卸载全局导航。
 */
export function AppNavigationProvider({ children }: { readonly children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const [history, setHistory] = useState<NavigationHistory>(() => ({
    keys: [location.key],
    index: 0,
  }));
  const leaveGuard = useRef<LeaveGuard | null>(null);
  const pendingNavigation = useRef(false);

  useLayoutEffect(() => {
    pendingNavigation.current = false;
  }, [location.key]);

  // 在渲染子节点前同步新条目，避免首帧按钮状态滞后；重复渲染不会增加历史。
  if (history.keys[history.index] !== location.key) {
    setHistory(recordNavigation(history, location.key, navigationType));
  }

  const registerLeaveGuard = useCallback((guard: LeaveGuard) => {
    leaveGuard.current = guard;
    return () => {
      if (leaveGuard.current === guard) leaveGuard.current = null;
    };
  }, []);

  /** 仅访问已知相邻条目；先确认离开，再导航，并忽略 POP 提交前的重复点击。 */
  const move = useCallback(
    (delta: -1 | 1) => {
      const index = history.index + delta;
      if (index < 0 || index >= history.keys.length) return;
      if (pendingNavigation.current) return;
      if (leaveGuard.current && !leaveGuard.current()) return;
      pendingNavigation.current = true;
      void navigate(delta);
    },
    [history, navigate],
  );

  const value = useMemo<AppNavigation>(
    () => ({
      canGoBack: history.index > 0,
      canGoForward: history.index < history.keys.length - 1,
      goBack: () => move(-1),
      goForward: () => move(1),
      registerLeaveGuard,
    }),
    [history, move, registerLeaveGuard],
  );

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

/** 获取页面历史操作；必须在 AppNavigationProvider 内调用，否则抛出错误。 */
export function useAppNavigation(): AppNavigation {
  const navigation = useContext(NavigationContext);
  if (!navigation) throw new Error("页面导航必须在 AppNavigationProvider 内使用。");
  return navigation;
}

/**
 * 为当前页面注册标题栏导航的离开确认，卸载时自动注销。
 * guard 返回 false 时保持页面和历史位置不变；调用方应保持回调身份稳定。
 */
export function useNavigationLeaveGuard(guard: LeaveGuard): void {
  const { registerLeaveGuard } = useAppNavigation();
  useLayoutEffect(() => registerLeaveGuard(guard), [guard, registerLeaveGuard]);
}
