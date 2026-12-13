import type { Dispatch, SetStateAction } from "react";

import { deleteSession, updateSession } from "@meerkat/local-client";
import type { Project, Session } from "@meerkat/protocol";

import { useSessionStore } from "@/features/session/state/session-store";
import {
  deleteProject,
  setProjectArchived,
  setProjectPinned,
} from "@/features/project/api/projects";
import { withTerminalGuard } from "@/features/terminal/terminal-workspace";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { useSessionListSorting } from "./use-session-list-sorting";

interface ArchiveActionsOptions {
  selectedSessionId: string | null;
  projectId: string | null;
  projects: readonly Project[];
  disabled: boolean;
  disconnect: (sessionId: string) => void;
  connect: (sessionId: string) => Promise<void>;
  resetWorktree: () => void;
  newSession: (projectId?: string | null) => void;
  upsertSession: (session: Session) => void;
  removeSession: (sessionId: string) => void;
  setProjects: Dispatch<SetStateAction<Project[]>>;
  setIsMutating: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
}

/**
 * 协调导航列表的项目编辑、删除、归档、置顶及排序。
 * @param options - 当前选择、操作锁和工作区状态回调。
 * @returns 持久化并同步导航状态的动作；失败时通过工作区展示错误。
 */
export function useSessionListActions({
  selectedSessionId,
  projectId,
  projects,
  disabled,
  disconnect,
  connect,
  resetWorktree,
  newSession,
  upsertSession,
  removeSession,
  setProjects,
  setIsMutating,
  setError,
}: ArchiveActionsOptions) {
  const sorting = useSessionListSorting({ projects, disabled, setProjects, setError });
  const remove = async (sessionId: string): Promise<void> => {
    setIsMutating(true);
    try {
      disconnect(sessionId);
      await deleteSession(sessionId);
      removeSession(sessionId);
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  /** 删除成功后只断开并清除所属会话。其他项目的终端、草稿和导航状态继续保留。 */
  const removeProject = async (id: string): Promise<void> => {
    setIsMutating(true);
    try {
      await withTerminalGuard({ projectIds: [id] }, async () => {
        await deleteProject(id);
        const current = useSessionStore.getState();
        const removed = current.sessions.filter((session) => session.projectId === id);
        if (
          current.selectedSessionId
            ? removed.some((session) => session.sessionId === current.selectedSessionId)
            : projectId === id
        )
          newSession();
        for (const { sessionId } of removed) {
          disconnect(sessionId);
          removeSession(sessionId);
        }
        setProjects((items) => items.filter((project) => project.id !== id));
      });
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  const archiveSession = async (sessionId: string): Promise<void> => {
    setIsMutating(true);
    try {
      const updated = await updateSession(sessionId, { archived: true });
      upsertSession(updated);
      if (selectedSessionId === sessionId) {
        disconnect(sessionId);
        newSession();
      }
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  const archiveProject = async (id: string): Promise<void> => {
    setIsMutating(true);
    try {
      const updated = await setProjectArchived(id, true);
      setProjects((current) => current.map((project) => (project.id === id ? updated : project)));
      if (projectId === id) {
        if (selectedSessionId) disconnect(selectedSessionId);
        newSession();
      }
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  /** 保存会话置顶状态并更新列表；失败时保持当前状态并展示错误，不切换会话。 */
  const pinSession = async (sessionId: string, pinned: boolean): Promise<void> => {
    if (disabled || sorting.isSorting) return;
    setIsMutating(true);
    setError(null);
    try {
      upsertSession(await updateSession(sessionId, { pinned }));
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  /** 保存项目置顶状态并更新列表；失败时保持当前状态及选择，错误交给工作区展示。 */
  const pinProject = async (id: string, pinned: boolean): Promise<void> => {
    if (disabled || sorting.isSorting) return;
    setIsMutating(true);
    setError(null);
    try {
      const updated = await setProjectPinned(id, pinned);
      setProjects((current) => current.map((project) => (project.id === id ? updated : project)));
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  /**
   * 将新建或已登记的项目放入列表（按 ID 去重），并切换到该项目的空白会话。
   *
   * @param project - 后端返回的项目记录。不创建 Pi Session，也不调用模型。
   */
  const addProject = (project: Project): void => {
    setProjects((current) =>
      current.some(({ id }) => id === project.id)
        ? current.map((item) => (item.id === project.id ? project : item))
        : [...current, project],
    );
    newSession(project.id);
  };

  /** 同步保存后的名称与目录；仅目录变化时重连当前会话，保留未发送草稿。 */
  const applyProjectUpdate = (project: Project): void => {
    const previous = projects.find((item) => item.id === project.id);
    const rootChanged = previous?.rootPath !== project.rootPath;
    const directoriesChanged =
      rootChanged ||
      JSON.stringify(previous?.additionalRootPaths ?? []) !==
        JSON.stringify(project.additionalRootPaths ?? []);
    setProjects((current) => current.map((item) => (item.id === project.id ? project : item)));
    if (!directoriesChanged) return;
    const state = useSessionStore.getState();
    const sessionId = state.selectedSessionId;
    const session = state.sessions.find((item) => item.sessionId === sessionId);
    if (sessionId && session?.projectId === project.id) {
      disconnect(sessionId);
      void connect(sessionId);
    } else if (!sessionId && projectId === project.id && rootChanged) resetWorktree();
  };

  return {
    remove,
    removeProject,
    archiveSession,
    archiveProject,
    pinSession,
    pinProject,
    addProject,
    applyProjectUpdate,
    ...sorting,
  };
}
