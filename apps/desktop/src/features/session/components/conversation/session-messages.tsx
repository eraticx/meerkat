import { useCallback, useDeferredValue, useMemo, useRef, useState } from "react";
import { Bot, LoaderCircle } from "lucide-react";

import type {
  ImageRequestState,
  PlanExecutionDetails,
  ImageRequest,
  LeadingContinuation,
  QuotedReferenceEntry,
  ResponseFileChangesData,
  SessionPlan,
} from "@meerkat/protocol";
import type { PiAssistantMessage, PiSessionEntry } from "@meerkat/protocol";

import type { AddQuoteOptions } from "@/features/session/hooks/use-response-quotes";
import type { ImageCreation } from "@/features/image-generation/hooks/use-image-creation";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { AssistantGeneratingDots } from "./session-message-row";
import {
  SessionConversationRows,
  type ConversationRowContext,
  type ToolGroupChoices,
} from "./session-conversation-rows";
import { useConversationRenderWindow } from "./conversation-render-window";
import { useEventCallback } from "@/hooks/use-event-callback";
import type { ResponseGroup } from "@/features/session/state/session-continuation";
import { ConversationNavigation } from "./conversation-navigation";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { ResponseSelectionMenu } from "@/features/session/components/conversation/response-selection-menu";
import { t, useLocaleStore, useTranslation } from "@/lib/i18n";
import { useConversationScroll } from "@/features/session/hooks/conversation/use-conversation-scroll";
import type { SessionToolView } from "@/features/session/state/session-store";
import { useContinuationHistory } from "@/features/session/hooks/conversation/use-continuation-history";
import { useSessionConversation } from "@/features/session/hooks/conversation/use-session-conversation";
import { getSessionTaskProgress } from "@/features/session/state/session-task-state";

interface SessionMessagesProps {
  readonly workspace: SessionWorkspace;
  readonly creation: ImageCreation;
  readonly imageRequests: readonly ImageRequestState[];
  readonly onPreviewImage: (id: string) => void;
  readonly plans: readonly SessionPlan[];
  readonly currentPlanId: string | null;
  readonly planActionsDisabled: boolean;
  readonly onOpenPlan: (planId: string) => void;
  readonly entries: readonly PiSessionEntry[];
  readonly leafId: string | null;
  readonly leadingContinuation: LeadingContinuation | null;
  readonly streamingMessage: PiAssistantMessage | null;
  readonly optimisticUserMessages: SessionWorkspace["pendingUserMessages"];
  readonly tools: Readonly<Record<string, SessionToolView>>;
  readonly isLoading: boolean;
  readonly hasOlderHistory: boolean;
  readonly isLoadingHistory: boolean;
  readonly onLoadHistory: () => Promise<void>;
  readonly isActive: boolean;
  readonly isMutating: boolean;
  readonly isContinuing: boolean;
  readonly onContinue: (entryId: string) => Promise<void>;
  readonly onCopyResponse: (rootEntryId: string) => Promise<void>;
  readonly onAddQuote: (text: string, options?: AddQuoteOptions) => void;
  readonly onOpenFileChanges: (changes: ResponseFileChangesData, path: string | null) => void;
  /** Handles local file links from both history and streaming assistant text. */
  readonly onFileLinkClick: (target: string) => boolean;
  readonly editingEntryId: string | null;
  readonly editDraft: string;
  readonly editQuotes: readonly QuotedReferenceEntry[];
  readonly onStartEditing: (
    entryId: string,
    content: string,
    quotes: readonly QuotedReferenceEntry[],
  ) => void;
  readonly onEditDraftChange: (content: string) => void;
  readonly onEditQuotesChange: (quotes: readonly QuotedReferenceEntry[]) => void;
  readonly onCancelEditing: () => void;
  readonly onSubmitEditing: () => void;
}

const EMPTY_PLAN_EXECUTIONS: readonly PlanExecutionDetails[] = [];
const AUTO_LOAD_HISTORY_TOP_THRESHOLD = 128;

/** 为每个独立会话视口管理滚动状态；空白会话原地创建时沿用同一键避免重挂载闪烁。 */
export function SessionMessages(props: SessionMessagesProps) {
  return <SessionMessageViewport key={props.workspace.conversationViewKey} {...props} />;
}

/** 缓存历史仍需渲染 Markdown 和布局；让侧栏与标题先提交新会话的选中态。 */
function SessionMessageViewport(props: SessionMessagesProps) {
  const hasCachedHistory = props.workspace.view?.hasHydratedSnapshot && props.entries.length > 0;
  const readyToRender = useDeferredValue(true, hasCachedHistory ? false : undefined);
  if (!readyToRender) return <SessionMessagesLoading delayed />;

  return (
    <MessageScrollerProvider
      autoScroll
      defaultScrollPosition="last-anchor"
      scrollEdgeThreshold={32}
    >
      <SessionMessageList {...props} />
    </MessageScrollerProvider>
  );
}

/** 共用首屏加载提示；delayed 给能快速挂载的缓存列表留出时间，避免闪现。 */
function SessionMessagesLoading({ delayed = false }: { readonly delayed?: boolean }) {
  const { t } = useTranslation();
  return (
    <div
      className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-muted-foreground${
        delayed
          ? " animate-in fade-in fill-mode-both delay-150 duration-100 motion-reduce:duration-0"
          : ""
      }`}
      role="status"
    >
      <LoaderCircle className="size-5 motion-safe:animate-spin" aria-hidden="true" />
      <span className="text-sm">{t("正在加载消息")}</span>
    </div>
  );
}

/** 组合消息、分页和阅读操作；不持有第二套消息或运行状态。 */
function SessionMessageList({
  workspace,
  creation,
  imageRequests,
  onPreviewImage,
  plans,
  currentPlanId,
  planActionsDisabled,
  onOpenPlan,
  entries,
  leafId,
  leadingContinuation,
  streamingMessage,
  optimisticUserMessages,
  tools,
  isLoading,
  hasOlderHistory,
  isLoadingHistory,
  onLoadHistory,
  isActive,
  isMutating,
  isContinuing,
  onContinue,
  onCopyResponse,
  onAddQuote,
  onOpenFileChanges,
  onFileLinkClick,
  editingEntryId,
  editDraft,
  editQuotes,
  onStartEditing,
  onEditDraftChange,
  onEditQuotesChange,
  onCancelEditing,
  onSubmitEditing,
}: SessionMessagesProps) {
  useLocaleStore((state) => state.locale);
  const viewport = useRef<HTMLDivElement | null>(null);
  const transcript = useRef<HTMLDivElement | null>(null);
  const previousScrollTop = useRef(0);
  const loadingHistory = useRef(false);
  const [groupChoices, setGroupChoices] = useState<ToolGroupChoices>({});
  const [detailChoices, setDetailChoices] = useState<Readonly<Record<string, boolean>>>({});
  const choiceOrder = useRef(0);

  const {
    branch,
    groups,
    historyItems,
    streamingItems,
    currentToolRunId,
    turns,
    streamingTurn,
    optimisticMessages,
    latestUserEntryId,
    quotedMessages,
  } = useSessionConversation({
    sessionId: workspace.selectedSessionId ?? "",
    entries,
    leafId,
    leadingContinuation,
    streamingMessage,
    optimisticUserMessages,
    tools,
    plans,
    imageRequests,
    isActive,
    isContinuing,
  });
  const loadHistory = useEventCallback(async () => {
    if (loadingHistory.current || isLoadingHistory || !hasOlderHistory) return;
    loadingHistory.current = true;
    try {
      await onLoadHistory();
    } finally {
      loadingHistory.current = false;
    }
  });
  useContinuationHistory({
    branch,
    isActive,
    hasOlderHistory,
    isLoadingHistory,
    onLoadHistory: loadHistory,
  });
  // 运行提示独立于消息类型，覆盖工具结束到下一轮模型首个输出之间的空档。
  const showGenerating =
    isActive || (isMutating && optimisticMessages.some((message) => !message.sendError));

  // 首次进入含大条目的会话时等待初始快照引用补齐再挂载 Scroller，已完成首屏水合的会话不再回退卸载。
  const awaitingInitialHydration = Boolean(
    workspace.selectedSessionId &&
    !workspace.error &&
    workspace.view?.hasSnapshot &&
    !workspace.view.hasHydratedSnapshot &&
    workspace.view.pendingSnapshotBodyIds.length > 0 &&
    !optimisticMessages.length,
  );
  const showLoading = (isLoading && !optimisticMessages.length) || awaitingInitialHydration;
  const latestUserRowId =
    streamingItems.findLast((item) => item.kind === "message" && item.message.role === "user")
      ?.id ??
    historyItems.findLast((item) => item.kind === "message" && item.message.role === "user")?.id;
  const {
    pauseForReading,
    markScrollIntent,
    recordScroll,
    resumeLatest,
    jumpToMessage: scrollToConversationMessage,
    onUserMessageToggle: handleUserMessageToggle,
    onUserMessageResize: handleUserMessageResize,
  } = useConversationScroll({
    viewport,
    content: transcript,
    latestUserId: latestUserRowId,
    ready: !showLoading,
  });

  const { renderWindow, attachViewport, pinnedHistoryIds } = useConversationRenderWindow(
    viewport,
    historyItems,
    editingEntryId,
  );
  const jumpToMessage = useCallback(
    (id: string) => {
      renderWindow.ensureMounted(id);
      return scrollToConversationMessage(id);
    },
    [renderWindow, scrollToConversationMessage],
  );

  /** 顶部分页只负责请求，位置保留由 Scroller 的历史前插行为统一处理。 */
  const loadHistoryNearTop = useCallback(() => {
    const element = viewport.current;
    if (!element || !hasOlderHistory || isLoadingHistory) return;
    if (element.scrollTop <= AUTO_LOAD_HISTORY_TOP_THRESHOLD) void loadHistory();
  }, [hasOlderHistory, isLoadingHistory, loadHistory]);

  const handleScroll = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    recordScroll();
    if (element.scrollTop < previousScrollTop.current) loadHistoryNearTop();
    previousScrollTop.current = element.scrollTop;
  }, [loadHistoryNearTop, recordScroll]);

  const chooseGroup = useCallback((toolIds: readonly string[], expanded: boolean) => {
    const choice = { expanded, order: ++choiceOrder.current };
    setGroupChoices((previous) => ({
      ...previous,
      ...Object.fromEntries(toolIds.map((id) => [id, choice])),
    }));
  }, []);
  const chooseDetail = useCallback((id: string, expanded: boolean) => {
    setDetailChoices((previous) => ({ ...previous, [id]: expanded }));
  }, []);
  const copyResponse = useEventCallback((group: ResponseGroup) => onCopyResponse(group.id));
  const continueResponse = useEventCallback(onContinue);
  const openFileChanges = useEventCallback(onOpenFileChanges);
  const openFileLink = useEventCallback(onFileLinkClick);
  const openPlan = useEventCallback(onOpenPlan);
  const executePlan = useEventCallback(workspace.executePlan);
  const selectImage = useEventCallback(creation.setSource);
  const regenerate = useEventCallback(creation.regenerate);
  const startEditing = useEventCallback(onStartEditing);
  const editDraftChange = useEventCallback(onEditDraftChange);
  const editQuotesChange = useEventCallback(onEditQuotesChange);
  const cancelEditing = useEventCallback(onCancelEditing);
  const submitEditing = useEventCallback(onSubmitEditing);
  const retryMessage = useEventCallback(workspace.retryPendingMessage);
  const retryDisabled = isMutating || workspace.isSendingDraft;
  const editing = useMemo(
    () => ({
      editDraft,
      editQuotes,
      onStartEditing: startEditing,
      onEditDraftChange: editDraftChange,
      onEditQuotesChange: editQuotesChange,
      onCancelEditing: cancelEditing,
      onSubmitEditing: submitEditing,
      onUserMessageToggle: handleUserMessageToggle,
      onUserMessageResize: handleUserMessageResize,
    }),
    [
      editDraft,
      editQuotes,
      startEditing,
      editDraftChange,
      editQuotesChange,
      cancelEditing,
      submitEditing,
      handleUserMessageToggle,
      handleUserMessageResize,
    ],
  );
  const users = useMemo(
    () =>
      new Map(
        entries.flatMap((entry) =>
          entry.type === "message" && entry.message.role === "user"
            ? [[entry.id, entry.message] as const]
            : [],
        ),
      ),
    [entries],
  );
  const { requestsByUser, editingImageIds } = useMemo(() => {
    const requestsByUser = new Map<string, ImageRequest>();
    const editingImageIds = new Set<string>();
    for (const state of imageRequests) {
      if (state.userEntryId && state.request && !requestsByUser.has(state.userEntryId))
        requestsByUser.set(state.userEntryId, state.request);
      if (
        state.request?.sourceAttachmentId &&
        ["receiving", "accepted", "running"].includes(state.phase)
      )
        editingImageIds.add(state.request.sourceAttachmentId);
    }
    return { requestsByUser, editingImageIds };
  }, [imageRequests]);
  const { models, sourceId, modeDisabledReason, uncertain, isSubmitting } = creation;
  const imageCreation = useMemo(
    () => ({ models, sourceId, modeDisabledReason, uncertain, regenerate }),
    [models, sourceId, modeDisabledReason, uncertain, regenerate],
  );
  const planExecutions = workspace.view?.planExecutions ?? EMPTY_PLAN_EXECUTIONS;
  const startingPlanId = workspace.startingPlanId;
  const imageError = workspace.setError;
  const imageActionsDisabled = isActive || isMutating || isSubmitting || Boolean(uncertain);
  const sessionId = workspace.selectedSessionId ?? "";
  const rowContext = useMemo<ConversationRowContext>(
    () => ({
      sessionId,
      currentToolRunId,
      active: isActive,
      mutating: isMutating,
      continuing: isContinuing,
      latestUserEntryId,
      quotedMessages,
      requestsByUser,
      users,
      editingImageIds,
      editing,
      editingEntryId,
      groupChoices,
      detailChoices,
      chooseGroup,
      chooseDetail,
      currentPlanId,
      planExecutions,
      startingPlanId,
      planActionsDisabled,
      openPlan,
      executePlan,
      imageCreation,
      imageActionsDisabled,
      previewImage: onPreviewImage,
      selectImage,
      imageError,
      continueResponse,
      copyResponse,
      openFileChanges,
      openFileLink,
      retryMessage,
      retryDisabled,
    }),
    [
      sessionId,
      currentToolRunId,
      isActive,
      isMutating,
      isContinuing,
      latestUserEntryId,
      quotedMessages,
      requestsByUser,
      users,
      editingImageIds,
      editing,
      editingEntryId,
      groupChoices,
      detailChoices,
      chooseGroup,
      chooseDetail,
      currentPlanId,
      planExecutions,
      startingPlanId,
      planActionsDisabled,
      openPlan,
      executePlan,
      imageCreation,
      imageActionsDisabled,
      onPreviewImage,
      selectImage,
      imageError,
      continueResponse,
      copyResponse,
      openFileChanges,
      openFileLink,
      retryMessage,
      retryDisabled,
    ],
  );

  if (showLoading) return <SessionMessagesLoading />;

  return (
    <MessageScroller className="min-w-0 flex-1">
      <MessageScrollerViewport
        ref={attachViewport}
        aria-label={t("对话消息")}
        onScroll={handleScroll}
        onPointerDownCapture={pauseForReading}
        onKeyDownCapture={(event) => {
          if (
            ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)
          )
            markScrollIntent();
          else pauseForReading();
        }}
        onTouchMove={markScrollIntent}
        onWheel={(event) => {
          markScrollIntent();
          if (event.deltaY < 0) loadHistoryNearTop();
        }}
      >
        {/* 提示置于条目容器外，避免固定首行遮蔽 Scroller 对历史前插的识别。 */}
        {hasOlderHistory ? (
          <div className="flex justify-center py-3 text-xs text-muted-foreground" role="status">
            {isLoadingHistory ? "正在加载…" : "向上滚动加载更早的消息"}
          </div>
        ) : null}
        <MessageScrollerContent ref={transcript} className="gap-0 py-8" aria-busy={showGenerating}>
          {!showGenerating &&
          groups.length === 0 &&
          !optimisticMessages.length &&
          !streamingMessage &&
          !plans.length ? (
            <MessageScrollerItem
              messageId="empty:conversation"
              className="flex min-h-64 flex-1 flex-col items-center justify-center px-6 text-center"
            >
              <span className="mb-4 flex size-10 items-center justify-center rounded-lg border border-border/80 bg-muted/40">
                <Bot className="size-5 text-muted-foreground" />
              </span>
              <h2 className="text-base font-semibold">Meerkat</h2>
              <p className="mt-1 text-sm text-muted-foreground">有什么可以帮你？</p>
            </MessageScrollerItem>
          ) : (
            <>
              <SessionConversationRows
                historyItems={historyItems}
                streamingItems={streamingItems}
                context={rowContext}
                renderWindow={renderWindow}
                pinnedHistoryIds={pinnedHistoryIds}
              />
              {showGenerating ? (
                <MessageScrollerItem
                  messageId="status:generating"
                  className="mx-auto mb-4 w-full max-w-3xl px-6"
                >
                  <AssistantGeneratingDots />
                </MessageScrollerItem>
              ) : null}
            </>
          )}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <ResponseSelectionMenu
        viewport={viewport}
        disabled={
          isMutating ||
          creation.imageMode ||
          Boolean(
            workspace.view?.pendingUiRequest?.method === "questionnaire" &&
            workspace.view.questionnaireDraft,
          )
        }
        resetKey={workspace.selectedSessionId ?? ""}
        onAddQuote={onAddQuote}
      />
      <ConversationNavigation
        turns={turns}
        streamingTurn={streamingTurn}
        historyItems={historyItems}
        streamingItems={streamingItems}
        onSelectMessage={jumpToMessage}
        onReturnLatest={resumeLatest}
        avoidTaskBadge={getSessionTaskProgress(workspace.view, workspace.isStopping) !== null}
      />
    </MessageScroller>
  );
}
