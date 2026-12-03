import { useRef, useState, type Dispatch, type SetStateAction } from "react";

import { listSessions, reorderSessions } from "@meerkat/local-client";
import type { Project } from "@meerkat/protocol";

import { listProjects, reorderProjects } from "@/features/project/api/projects";
import { useSessionStore } from "@/features/session/state/session-store";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

interface SessionListSortingOptions {
  readonly projects: readonly Project[];
  readonly disabled: boolean;
  readonly setProjects: Dispatch<SetStateAction<Project[]>>;
  readonly setError: Dispatch<SetStateAction<string | null>>;
}

/**
 * 串行保存侧边栏排序；可见 ID 填回原槽位，保留归档和折叠项的位置。
 * @param options - 项目列表、变更锁及状态回调。
 * @returns 乐观排序动作和保存状态；失败恢复位置并读取后端顺序，错误交给工作区展示。
 */
export function useSessionListSorting({
  projects,
  disabled,
  setProjects,
  setError,
}: SessionListSortingOptions) {
  const saving = useRef(false);
  const [isSorting, setIsSorting] = useState(false);

  const sortProjects = async (visibleIds: readonly string[]): Promise<void> => {
    if (
      disabled ||
      saving.current ||
      !validVisibleIds(
        projects.filter((p) => !p.archived).map((p) => p.id),
        visibleIds,
      )
    )
      return;
    const beforeIds = projects.map((project) => project.id);
    const next = placeInSlots(projects, visibleIds, (project) => project.id);
    const nextIds = next.map((project) => project.id);
    if (beforeIds.every((id, index) => id === nextIds[index])) return;
    saving.current = true;
    setIsSorting(true);
    setError(null);
    setProjects((current) => placeInSlots(current, nextIds, (project) => project.id));
    try {
      await reorderProjects(nextIds);
    } catch (cause) {
      setProjects((current) => placeInSlots(current, beforeIds, (project) => project.id));
      setError(chatWorkspaceErrorMessage(cause));
      try {
        setProjects(await listProjects());
      } catch {
        // 保留恢复后的顺序和原始保存错误。
      }
    } finally {
      saving.current = false;
      setIsSorting(false);
    }
  };

  const sortSessions = async (
    projectId: string | null,
    visibleIds: readonly string[],
  ): Promise<void> => {
    if (disabled || saving.current) return;
    const group = useSessionStore
      .getState()
      .sessions.filter((session) => session.projectId === projectId);
    if (
      !validVisibleIds(
        group.filter((s) => !s.archived).map((s) => s.sessionId),
        visibleIds,
      )
    )
      return;
    const beforeIds = group.map((session) => session.sessionId);
    const nextIds = placeInSlots(group, visibleIds, (session) => session.sessionId).map(
      (session) => session.sessionId,
    );
    if (beforeIds.every((id, index) => id === nextIds[index])) return;
    saving.current = true;
    setIsSorting(true);
    setError(null);
    useSessionStore.setState((state) => ({
      sessions: placeInSlots(state.sessions, nextIds, (session) => session.sessionId),
    }));
    try {
      const saved = await reorderSessions({ projectId, sessionIds: nextIds });
      const orders = new Map(saved.map((session) => [session.sessionId, session.sortOrder]));
      useSessionStore.setState((state) => ({
        sessions: state.sessions.map((session) => {
          const sortOrder = orders.get(session.sessionId);
          return sortOrder !== undefined && session.projectId === projectId
            ? { ...session, sortOrder }
            : session;
        }),
      }));
    } catch (cause) {
      useSessionStore.setState((state) => {
        const groupIds = new Set(
          state.sessions
            .filter((session) => session.projectId === projectId)
            .map((session) => session.sessionId),
        );
        return {
          sessions: placeInSlots(
            state.sessions,
            beforeIds.filter((id) => groupIds.has(id)),
            (session) => session.sessionId,
          ),
        };
      });
      setError(chatWorkspaceErrorMessage(cause));
      try {
        const atRefresh = new Map(
          useSessionStore.getState().sessions.map((session) => [session.sessionId, session]),
        );
        const loaded = await listSessions();
        useSessionStore.setState((state) => {
          const current = new Map(state.sessions.map((session) => [session.sessionId, session]));
          // 后端决定位置；获取期间本地新建、删除及归属变更优先，内容始终取最新值。
          const changedMembership = (id: string) => {
            const before = atRefresh.get(id);
            const latest = current.get(id);
            return before?.projectId !== latest?.projectId || before?.archived !== latest?.archived;
          };
          const refreshed = loaded
            .filter(
              (session) => session.projectId === projectId && !changedMembership(session.sessionId),
            )
            .map((session) => {
              const latest = current.get(session.sessionId);
              return latest
                ? { ...latest, projectId, sortOrder: session.sortOrder, archived: session.archived }
                : session;
            });
          const refreshedIds = new Set(refreshed.map((session) => session.sessionId));
          let index = 0;
          const sessions = state.sessions.flatMap((session) => {
            if (changedMembership(session.sessionId)) return [session];
            if (session.projectId !== projectId)
              return refreshedIds.has(session.sessionId) ? [] : [session];
            const replacement = refreshed[index++];
            return replacement ? [replacement] : [];
          });
          sessions.push(...refreshed.slice(index));
          return { sessions };
        });
      } catch {
        // 获取列表失败时仍保留最新内容及恢复后的本地位置。
      }
    } finally {
      saving.current = false;
      setIsSorting(false);
    }
  };

  return { sortProjects, sortSessions, isSorting };
}

/** 仅替换指定 ID 的槽位，忽略保存期间已移除的项，保留其余项及最新内容。 */
function placeInSlots<T>(
  items: readonly T[],
  ids: readonly string[],
  getId: (item: T) => string,
): T[] {
  const byId = new Map(items.map((item) => [getId(item), item]));
  const ordered = ids.flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
  const included = new Set(ids);
  let index = 0;
  return items.map((item) => (included.has(getId(item)) ? (ordered[index++] ?? item) : item));
}

/** 可见项可以是折叠列表的子集，但必须仍存在且没有重复。 */
function validVisibleIds(currentIds: readonly string[], ids: readonly string[]): boolean {
  const current = new Set(currentIds);
  return ids.length > 1 && new Set(ids).size === ids.length && ids.every((id) => current.has(id));
}
