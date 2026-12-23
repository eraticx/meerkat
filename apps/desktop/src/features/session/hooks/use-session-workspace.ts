import { ensureChatSession as ensureOrdinarySession } from "./chat-session-creation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  compactSession,
  deleteQueuedSessionMessage,
  listSessions,
  setSessionModel,
  setSessionThinkingLevel,
  updateSession,
} from "@meerkat/local-client";
import type {
  Agent,
  LastUsedModel,
  ModelProvider,
  PermissionMode,
  PiThinkingLevel,
  Project,
} from "@meerkat/protocol";

import { useChatDrafts } from "./use-chat-drafts";
import { listAgents } from "@/lib/api/agents";
import { listModelProviders } from "@/lib/api/model-providers";
import { listProjects } from "@/features/project/api/projects";
import { useSessionStore } from "@/features/session/state/session-store";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { availableSessionModels } from "./session-model-selection";
import { useLastProject } from "@/features/project/hooks/use-last-project";
import { useLastSessionSettings } from "./use-last-session-settings";
import { useSessionWorktree } from "./use-session-worktree";
import { useSessionListActions } from "./use-session-list-actions";
import { useSessionHistory } from "@/features/session/hooks/conversation/use-session-history";
import { useSessionEventStream } from "@/features/session/hooks/runtime/use-session-event-stream";
import { stopSessionView } from "@/features/session/hooks/runtime/session-stop";
import { useSessionUiResponse } from "./use-session-ui-response";
import { useSessionRuntimeStatus } from "./use-session-runtime-status";
import { useSessionNotifications } from "./use-session-notifications";
import { useSessionNotificationStore } from "@/features/session/state/session-notification-store";
import { useSessionMessageEditing } from "@/features/session/hooks/conversation/use-session-message-editing";
import { useSessionContinuation } from "./use-session-continuation";
import { useSessionPlanning } from "@/features/session/hooks/planning/use-session-planning";
import { useSessionTitle } from "./use-session-title";
import { useResponseQuotes } from "./use-response-quotes";
import { usePendingUserMessages } from "./use-pending-user-message";
import { useSessionSubmission } from "./use-session-submission";

/** 协调 Pi 会话，启动时恢复最近使用的项目及会话控制项。 */
export function useSessionWorkspace(isActive: boolean) {
  const {
    sessions,
    selectedSessionId,
    views,
    setSessions,
    upsertSession,
    removeSession,
    selectSession,
    setConnected,
    setActive,
    clearExtensionNotice,
    clearExtensionErrors,
    applyFrames,
  } = useSessionStore(
    useShallow((state) => ({
      sessions: state.sessions,
      selectedSessionId: state.selectedSessionId,
      views: state.views,
      setSessions: state.setSessions,
      upsertSession: state.upsertSession,
      removeSession: state.removeSession,
      selectSession: state.selectSession,
      setConnected: state.setConnected,
      setActive: state.setActive,
      clearExtensionNotice: state.clearExtensionNotice,
      clearExtensionErrors: state.clearExtensionErrors,
      applyFrames: state.applyFrames,
    })),
  );
  const selectedSession =
    sessions.find((session) => session.sessionId === selectedSessionId) ?? null;
  const [agents, setAgents] = useState<Agent[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [modelProviders, setModelProviders] = useState<ModelProvider[]>([]);
  const {
    modelSelection,
    permissionMode,
    thinkingLevel,
    thinkingLevels,
    initialThinkingLevel,
    setModelSelection,
    setPermissionMode,
    setThinkingLevel,
    setDraftThinkingLevel,
    resetDraftThinking,
    validateModelSelection,
  } = useLastSessionSettings(selectedSession, modelProviders);
  const { projectId, setProjectId, validateProject } = useLastProject();
  const [agentId, setAgentId] = useState<string | null>(null);
  const [navigationEpoch, setNavigationEpoch] = useState(0);
  const [promotedSession, setPromotedSession] = useState<{
    readonly epoch: number;
    readonly sessionId: string;
  } | null>(null);
  const navigationToken = useRef(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);
  const [stoppingSessionId, setStoppingSessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const {
    draft,
    attachments,
    isUploadingAttachments,
    isSendingDraft: isSendingChatDraft,
    setDraft,
    setSessionDraft,
    moveToSession,
    removeSessionDraft,
    beginSubmission,
    addAttachments,
    removeAttachment,
  } = useChatDrafts(selectedSessionId, projectId, setError);

  const view = selectedSessionId ? (views[selectedSessionId] ?? null) : null;
  const receiveNotifications = useSessionNotifications(isActive);
  const activeSessionIds = useSessionRuntimeStatus(receiveNotifications, setError);
  const pendingMessages = usePendingUserMessages(selectedSessionId, projectId, views);
  const {
    pendingUserMessages,
    hasPendingSubmission,
    movePendingMessagesToSession,
    removeSessionPendingMessages,
  } = pendingMessages;
  const isSendingDraft = isSendingChatDraft || hasPendingSubmission();
  const {
    quotes,
    focusRequest: quoteFocusRequest,
    addQuote,
    removeQuote,
    clearQuotes,
  } = useResponseQuotes(selectedSessionId, isMutating);
  const availableModels = useMemo(() => availableSessionModels(modelProviders), [modelProviders]);

  const { connect, disconnect, refreshSnapshot } = useSessionEventStream({
    isActive,
    selectedSessionId,
    applyFrames,
    setConnected,
    setSessionDraft,
    setError,
  });
  const { resetWorktree, ...worktreeSelection } = useSessionWorktree({
    session: selectedSession,
    isMutating,
    isBusy: Boolean(view?.isActive || view?.steering.length || view?.followUp.length),
    navigationToken,
    setIsMutating,
    setError,
    connect,
  });
  const { isRespondingUi, respondUi } = useSessionUiResponse(
    selectedSessionId,
    refreshSnapshot,
    setError,
  );
  const history = useSessionHistory(selectedSessionId, setError, refreshSnapshot);
  const continuation = useSessionContinuation(selectedSessionId, refreshSnapshot, setError);
  const planning = useSessionPlanning({
    sessionId: selectedSessionId,
    view,
    isMutating,
    setIsMutating,
    refreshSnapshot,
    setError,
  });
  const messageEditing = useSessionMessageEditing({
    sessionId: selectedSessionId,
    session: selectedSession,
    modelSelection,
    isSessionActive: view?.isActive ?? false,
    isMutating,
    setIsMutating,
    setSessionActive: setActive,
    refreshSnapshot,
    setError,
  });

  useEffect(() => {
    if (!isActive) return;
    const controller = new AbortController();
    const knownSessions = useSessionStore.getState().sessions;
    setIsLoading(true);
    void Promise.all([
      listSessions(controller.signal),
      listAgents(controller.signal),
      listProjects(controller.signal),
      listModelProviders(controller.signal),
    ])
      .then(([loadedSessions, loadedAgents, loadedProjects, models]) => {
        if (controller.signal.aborted) return;
        const loadedIds = new Set(loadedSessions.map(({ sessionId }) => sessionId));
        for (const session of knownSessions) {
          if (loadedIds.has(session.sessionId)) continue;
          removeSessionDraft(session.sessionId);
          removeSessionPendingMessages(session.sessionId);
        }
        setSessions(loadedSessions);
        setAgents(loadedAgents);
        setProjects(loadedProjects);
        validateProject(loadedProjects);
        setModelProviders(models.providers);
        validateModelSelection(models.providers, models.lastUsedModel);
        setAgentId(loadedAgents.find(({ isDefault }) => isDefault)?.id ?? null);
        const currentSessionId = useSessionStore.getState().selectedSessionId;
        const currentExists = loadedSessions.some(
          ({ sessionId }) => sessionId === currentSessionId,
        );
        if (currentSessionId && !currentExists) {
          navigationToken.current += 1;
          setNavigationEpoch(navigationToken.current);
          setPromotedSession(null);
          selectSession(null);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => controller.abort();
  }, [
    isActive,
    removeSessionDraft,
    removeSessionPendingMessages,
    selectSession,
    setSessions,
    validateModelSelection,
    validateProject,
  ]);

  useEffect(() => {
    if (!selectedSession) return;
    setProjectId(selectedSession.projectId);
    setAgentId(selectedSession.agentId);
  }, [selectedSession, setProjectId]);

  /** 显式导航使未完成操作失效；聊天草稿按归属保留，只重置引用和临时视图。 */
  const resetNavigation = () => {
    navigationToken.current += 1;
    setNavigationEpoch(navigationToken.current);
    setPromotedSession(null);
    resetDraftThinking();
    clearQuotes();
    messageEditing.cancelEditingMessage();
  };

  /** 新建空白会话，沿用最近的权限和模型；模型设置了默认强度时优先采用它。 */
  const newSession = (nextProjectId: string | null = null) => {
    resetNavigation();
    selectSession(null);
    planning.resetPlanning();
    setProjectId(nextProjectId);
    resetWorktree();
  };

  /** 共用普通会话创建，聊天模型与每条冻结图片请求的模型分别保存。 */
  const ensureChatSession = () =>
    ensureOrdinarySession(
      selectedSessionId,
      modelSelection && agentId
        ? {
            ...modelSelection,
            projectId,
            workDirectory: worktreeSelection.worktreePath,
            agentId,
            permissionMode,
            mode: planning.mode,
            ...(initialThinkingLevel === null ? {} : { thinkingLevel: initialThinkingLevel }),
          }
        : null,
      { value: navigationToken.current, current: () => navigationToken.current },
      connect,
      (sessionId) => {
        setPromotedSession({ epoch: navigationToken.current, sessionId });
        resetDraftThinking();
        moveToSession(sessionId);
        movePendingMessagesToSession(sessionId);
      },
    );

  const { submit, queueMessage, retryPendingMessage } = useSessionSubmission({
    sessionId: selectedSessionId,
    projectId,
    view,
    canSubmit: Boolean(modelSelection && agentId),
    isMutating,
    isSendingDraft,
    beginSubmission,
    quotes,
    clearQuotes,
    pending: pendingMessages,
    ensureChatSession,
    refreshSnapshot,
    getNavigationEpoch: () => navigationToken.current,
    setIsMutating,
    setError,
  });

  /** 撤回当前会话中的指定队列项。连接正常时由实时事件更新，断线时补读快照。 */
  const deleteQueuedMessage = async (messageId: string): Promise<void> => {
    if (!selectedSessionId) return;
    const sessionId = selectedSessionId;
    const epoch = navigationToken.current;
    setError(null);
    try {
      await deleteQueuedSessionMessage(sessionId, messageId);
      if (
        navigationToken.current === epoch &&
        !useSessionStore.getState().views[sessionId]?.isConnected
      )
        await refreshSnapshot(sessionId);
    } catch (cause) {
      if (navigationToken.current === epoch) setError(chatWorkspaceErrorMessage(cause));
    }
  };

  const stop = async (): Promise<void> => {
    if (!selectedSessionId || stoppingSessionId === selectedSessionId) return;
    const sessionId = selectedSessionId;
    setIsMutating(true);
    setStoppingSessionId(sessionId);
    setError(null);
    try {
      await stopSessionView(sessionId, useSessionStore.getState().views[sessionId]);
      await refreshSnapshot(sessionId);
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setStoppingSessionId((current) => (current === sessionId ? null : current));
      setIsMutating(false);
    }
  };

  const compact = async (): Promise<void> => {
    if (!selectedSessionId || view?.isActive) return;
    setIsMutating(true);
    setError(null);
    try {
      await compactSession(selectedSessionId);
      await refreshSnapshot(selectedSessionId);
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  const listActions = useSessionListActions({
    selectedSessionId,
    projectId,
    projects,
    disabled: isLoading || isMutating,
    disconnect,
    connect,
    resetWorktree,
    newSession,
    upsertSession,
    removeSession: (sessionId) => {
      if (useSessionStore.getState().selectedSessionId === sessionId) resetNavigation();
      removeSessionDraft(sessionId);
      removeSessionPendingMessages(sessionId);
      removeSession(sessionId);
    },
    setProjects,
    setIsMutating,
    setError,
  });

  const { rename, clearTitleError } = useSessionTitle(refreshSnapshot, setError);

  const updateControl = async (values: Parameters<typeof updateSession>[1]): Promise<void> => {
    if (!selectedSessionId) return;
    setIsMutating(true);
    try {
      const updated = await updateSession(selectedSessionId, values);
      upsertSession(updated);
      await connect(selectedSessionId);
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  /** 切换到不同模型时采用新模型的默认等级，已保存会话以 Backend 结果为准。 */
  const changeModel = async (selection: LastUsedModel): Promise<void> => {
    if (
      selection.providerId === modelSelection?.providerId &&
      selection.modelId === modelSelection.modelId
    )
      return;
    const previousSelection = modelSelection;
    const previousThinkingLevel = thinkingLevel;
    // 立即更新前端状态，提供即时 UI 反馈
    setModelSelection(selection);
    setThinkingLevel(null);
    if (!selectedSessionId) return;
    setIsMutating(true);
    try {
      // Pi 在更新模型时调整思考等级，快照返回实际状态。
      await setSessionModel(selectedSessionId, selection);
      await refreshSnapshot(selectedSessionId);
    } catch (cause) {
      // 出错时回滚前端状态
      setModelSelection(previousSelection);
      setThinkingLevel(previousThinkingLevel);
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  /** 覆盖当前草稿的默认等级，或保存并读回已创建会话的实际等级。 */
  const changeThinking = async (level: PiThinkingLevel): Promise<void> => {
    if (!selectedSessionId) return setDraftThinkingLevel(level);
    const previousThinkingLevel = thinkingLevel;
    setThinkingLevel(level);
    setIsMutating(true);
    try {
      await setSessionThinkingLevel(selectedSessionId, { level });
      await refreshSnapshot(selectedSessionId);
    } catch (cause) {
      setThinkingLevel(previousThinkingLevel);
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      setIsMutating(false);
    }
  };

  /**
   * 对话消息视口的稳定挂载键：空白会话原地创建并过渡到新会话时沿用同一视口，
   * 显式切换或新建空白会话时切换键值以隔离滚动与折叠状态。
   */
  const conversationViewKey =
    promotedSession &&
    promotedSession.epoch === navigationEpoch &&
    promotedSession.sessionId === selectedSessionId
      ? `draft:${navigationEpoch}`
      : (selectedSessionId ?? `draft:${navigationEpoch}`);

  return {
    navigationEpoch,
    conversationViewKey,
    getNavigationEpoch: () => navigationToken.current,
    ensureChatSession,
    refreshSnapshot,
    sessions,
    activeSessionIds,
    selectedSessionId,
    selectedSession,
    view,
    agents,
    projects,
    modelProviders,
    availableModels,
    modelSelection,
    projectId,
    ...worktreeSelection,
    agentId,
    permissionMode,
    thinkingLevel,
    thinkingLevels,
    draft,
    quotes,
    quoteFocusRequest,
    addQuote,
    removeQuote,
    ...messageEditing,
    ...history,
    ...continuation,
    ...planning,
    attachments,
    isUploadingAttachments,
    isSendingDraft,
    isLoading,
    // 首个快照到达前展示 loading；终止性加载错误交由现有错误提示呈现。
    isLoadingSession: Boolean(selectedSessionId && !view?.hasSnapshot && !error),
    isMutating,
    isRespondingUi,
    isStopping: stoppingSessionId === selectedSessionId,
    error,
    pendingUserMessages,
    retryPendingMessage,
    setDraft,
    setSessionDraft,
    setProjectId: (value: string | null) => {
      resetWorktree();
      setProjectId(value);
      if (selectedSessionId) void updateControl({ projectId: value });
    },
    setAgentId: (value: string) => {
      setAgentId(value);
      if (selectedSessionId) void updateControl({ agentId: value });
    },
    setPermissionMode: (value: PermissionMode) => {
      setPermissionMode(value);
      if (selectedSessionId) void updateControl({ permissionMode: value });
    },
    setError,
    selectSession: (sessionId: string) => {
      useSessionNotificationStore.getState().markRead(sessionId);
      if (sessionId === useSessionStore.getState().selectedSessionId) return;
      resetNavigation();
      setError(null);
      selectSession(sessionId);
    },
    newSession,
    submit,
    queueMessage,
    deleteQueuedMessage,
    stop,
    compact,
    ...listActions,
    rename,
    changeModel,
    changeThinking,
    addAttachments,
    removeAttachment,
    respondUi,
    clearExtensionNotice,
    clearTitleError,
    clearExtensionErrors,
  };
}

export type SessionWorkspace = ReturnType<typeof useSessionWorkspace>;
