import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Session } from "@meerkat/protocol";

interface SidebarUnpinRevealOptions {
  readonly sessions: readonly Session[];
  readonly ordinarySessions: readonly Session[];
  readonly selectedSessionId: string | null;
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  /** 分组展开、列表成员和搜索变化的签名，用于在目标行挂载后继续定位。 */
  readonly structureKey: string;
  readonly collapsedSessionLimit: number;
  /** 展开目标分组；showAll 为 true 时同时突破项目默认展示上限。 */
  readonly onReveal: (projectId: string | null, showAll: boolean) => void;
}

/**
 * 当前会话成功取消置顶后展开原分组并滚动到条目；保存失败和其他会话操作不触发定位。
 * @param options - 已提交的列表、当前选择、侧栏容器及分组展开回调。
 */
export function useSidebarUnpinReveal({
  sessions,
  ordinarySessions,
  selectedSessionId,
  viewportRef,
  structureKey,
  collapsedSessionLimit,
  onReveal,
}: SidebarUnpinRevealOptions): void {
  const previousSelectedSession = useRef<Pick<Session, "sessionId" | "pinned"> | null>(null);
  const revealSessionId = useRef<string | null>(null);

  useLayoutEffect(() => {
    const selectedSession = sessions.find((session) => session.sessionId === selectedSessionId);
    const selectedOrdinarySession = ordinarySessions.find(
      (session) => session.sessionId === selectedSessionId,
    );
    const previous = previousSelectedSession.current;
    previousSelectedSession.current = selectedSession ?? null;

    if (previous?.sessionId === selectedSessionId && previous.pinned && selectedOrdinarySession) {
      revealSessionId.current = selectedOrdinarySession.sessionId;
      const position = ordinarySessions
        .filter((session) => session.projectId === selectedOrdinarySession.projectId)
        .findIndex((session) => session.sessionId === selectedSessionId);
      onReveal(selectedOrdinarySession.projectId, position >= collapsedSessionLimit);
    }

    if (!selectedOrdinarySession || revealSessionId.current !== selectedSessionId) {
      revealSessionId.current = null;
      return;
    }
    if (!revealSessionId.current) return;
    const row = viewportRef.current?.querySelector<HTMLElement>(
      `[data-sidebar-session-id="${CSS.escape(revealSessionId.current)}"]`,
    );
    // 分组展开的新提交完成后再滚动；不切换会话或焦点。
    if (row) {
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
      revealSessionId.current = null;
    }
  }, [
    sessions,
    ordinarySessions,
    selectedSessionId,
    structureKey,
    viewportRef,
    collapsedSessionLimit,
    onReveal,
  ]);
}
