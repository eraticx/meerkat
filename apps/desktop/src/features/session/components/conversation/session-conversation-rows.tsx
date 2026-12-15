import { memo, useCallback, useMemo, useSyncExternalStore, type ComponentProps } from "react";
import type {
  ImageRequest,
  PiAgentMessage,
  PlanExecutionDetails,
  QuotedUserMessage,
} from "@meerkat/protocol";
import type { ResponseGroup } from "@/features/session/state/session-continuation";
import { MessageScrollerItem } from "@/components/ui/message-scroller";
import { useLocaleStore } from "@/lib/i18n";
import type { ConversationRenderItem } from "./conversation-render-items";
import type { ConversationRenderWindow } from "./conversation-render-window";
import { MessageRow, ResponseGroupFooter } from "./session-message-row";
import { ToolExecutionGroup } from "./collapsible-tool-view";
import { SessionPlanCards } from "@/features/session/components/planning/session-plan-cards";
import { ImageRequestView } from "@/features/image-generation/components/image-request-view";

type MessageProps = ComponentProps<typeof MessageRow>;
type ImageProps = ComponentProps<typeof ImageRequestView>;
type FooterProps = ComponentProps<typeof ResponseGroupFooter>;
type PlanProps = ComponentProps<typeof SessionPlanCards>;
export type ToolGroupChoices = Readonly<Record<string, { expanded: boolean; order: number }>>;

/** Only committed view data and user actions cross into the memoized history; streamed text stays in its rows. */
export interface ConversationRowContext {
  readonly sessionId: string;
  readonly currentToolRunId: string | undefined;
  readonly active: boolean;
  readonly mutating: boolean;
  readonly continuing: boolean;
  readonly latestUserEntryId: string | undefined;
  readonly quotedMessages: ReadonlyMap<string, QuotedUserMessage>;
  readonly requestsByUser: ReadonlyMap<string, ImageRequest>;
  readonly users: ReadonlyMap<string, Extract<PiAgentMessage, { role: "user" }>>;
  readonly editingImageIds: ReadonlySet<string>;
  readonly editing: Pick<
    MessageProps,
    | "editDraft"
    | "editQuotes"
    | "onStartEditing"
    | "onEditDraftChange"
    | "onEditQuotesChange"
    | "onCancelEditing"
    | "onSubmitEditing"
    | "onUserMessageToggle"
    | "onUserMessageResize"
  >;
  readonly editingEntryId: string | null;
  readonly groupChoices: ToolGroupChoices;
  readonly detailChoices: Readonly<Record<string, boolean>>;
  readonly chooseGroup: (ids: readonly string[], expanded: boolean) => void;
  readonly chooseDetail: (id: string, expanded: boolean) => void;
  readonly currentPlanId: string | null;
  readonly planExecutions: readonly PlanExecutionDetails[];
  readonly startingPlanId: string | null;
  readonly planActionsDisabled: boolean;
  readonly openPlan: PlanProps["onOpen"];
  readonly executePlan: PlanProps["onExecute"];
  readonly imageCreation: ImageProps["creation"];
  readonly imageActionsDisabled: boolean;
  readonly previewImage: ImageProps["setPreview"];
  readonly selectImage: ImageProps["onSelectImage"];
  readonly imageError: ImageProps["onError"];
  readonly continueResponse: FooterProps["onContinue"];
  readonly copyResponse: (group: ResponseGroup) => Promise<void>;
  readonly openFileChanges: FooterProps["onOpenFileChanges"];
  /** Stable action shared by settled and streaming assistant Markdown rows. */
  readonly openFileLink: (target: string) => boolean;
  /** 按本地消息身份重发；等待受理或其他修改期间禁用。 */
  readonly retryMessage: (id: string) => Promise<void>;
  readonly retryDisabled: boolean;
}

/** 历史区与流式区共用一层 keyed 节点，分界移动时保留组件；历史节点按引用复用并由视口窗口按需挂载。 */
export const SessionConversationRows = memo(function SessionConversationRows({
  historyItems,
  streamingItems,
  context,
  renderWindow,
  pinnedHistoryIds,
}: {
  readonly historyItems: readonly ConversationRenderItem[];
  readonly streamingItems: readonly ConversationRenderItem[];
  readonly context: ConversationRowContext;
  readonly renderWindow: ConversationRenderWindow;
  readonly pinnedHistoryIds: ReadonlySet<string>;
}) {
  const historyRows = useMemo(
    () =>
      historyItems.map((item) => (
        <ConversationScrollerItem
          key={item.id}
          item={item}
          context={context}
          renderWindow={renderWindow}
          pinned={pinnedHistoryIds.has(item.id)}
        />
      )),
    [historyItems, context, renderWindow, pinnedHistoryIds],
  );
  // 返回扁平的 scroller 条目，让同一个 key 跨越历史/流式分界时仍属于同一父节点。
  return [
    ...historyRows,
    ...streamingItems.map((item) => (
      <ConversationScrollerItem
        key={item.id}
        item={item}
        context={context}
        renderWindow={renderWindow}
        alwaysMounted
      />
    )),
  ];
});

const ConversationScrollerItem = memo(function ConversationScrollerItem({
  item,
  context,
  renderWindow,
  pinned = false,
  alwaysMounted = false,
}: {
  readonly item: ConversationRenderItem;
  readonly context: ConversationRowContext;
  readonly renderWindow: ConversationRenderWindow;
  readonly pinned?: boolean;
  readonly alwaysMounted?: boolean;
}) {
  const forceMounted = alwaysMounted || pinned || item.kind === "anchor";
  const subscribe = useCallback(
    (listener: () => void) => renderWindow.subscribe(item.id, listener),
    [renderWindow, item.id],
  );
  const getSnapshot = useCallback(
    () => forceMounted || renderWindow.isMounted(item.id),
    [forceMounted, renderWindow, item.id],
  );
  const mounted = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const attachRef = useCallback(
    (node: HTMLDivElement | null) => {
      renderWindow.register(item.id, node);
    },
    [renderWindow, item.id],
  );
  const placeholderHeight = mounted ? 0 : renderWindow.getPlaceholderHeight(item);

  return (
    <MessageScrollerItem
      ref={attachRef}
      messageId={item.id}
      scrollAnchor={item.kind === "message" && item.message.role === "user"}
      className={item.kind === "anchor" ? "h-0" : "mx-auto w-full max-w-3xl px-6"}
    >
      {mounted ? (
        <ConversationRow item={item} context={context} />
      ) : (
        <div aria-hidden="true" style={{ height: placeholderHeight }} />
      )}
    </MessageScrollerItem>
  );
});

const ConversationRow = memo(function ConversationRow({
  item,
  context,
}: {
  readonly item: ConversationRenderItem;
  readonly context: ConversationRowContext;
}) {
  useLocaleStore((state) => state.locale);
  if (item.kind === "anchor") return <span className="block h-0" data-turn-message-id={item.id} />;
  if (item.kind === "tools") {
    const toolIds = item.items.flatMap((entry) => (entry.kind === "tool" ? [entry.tool.key] : []));
    let choice: { expanded: boolean; order: number } | undefined;
    for (const id of toolIds) {
      const candidate = context.groupChoices[id];
      if (candidate && (!choice || candidate.order > choice.order)) choice = candidate;
    }
    return (
      <ToolExecutionGroup
        items={item.items}
        active={item.id === context.currentToolRunId}
        expanded={choice?.expanded ?? false}
        onExpandedChange={(expanded) => context.chooseGroup(toolIds, expanded)}
        detailExpanded={(id) => context.detailChoices[id]}
        onDetailExpandedChange={context.chooseDetail}
      />
    );
  }
  if (item.kind === "image")
    return (
      <ImageRequestView
        sessionId={context.sessionId}
        state={item.state}
        userMessage={context.users.get(item.state.userEntryId ?? "")}
        editingImageIds={context.editingImageIds}
        creation={context.imageCreation}
        disabled={context.imageActionsDisabled}
        setPreview={context.previewImage}
        onSelectImage={context.selectImage}
        onError={context.imageError}
      />
    );
  if (item.kind === "plans")
    return (
      <SessionPlanCards
        plans={item.plans}
        currentPlanId={context.currentPlanId}
        executions={context.planExecutions}
        startingPlanId={context.startingPlanId}
        disabled={context.planActionsDisabled}
        onOpen={context.openPlan}
        onExecute={context.executePlan}
      />
    );
  if (item.kind === "footer")
    return (
      <ResponseGroupFooter
        group={item.group}
        isActive={item.active}
        showFileChanges={item.showFileChanges}
        showCopy={item.showCopy}
        disabled={context.active || context.mutating || context.continuing}
        onContinue={context.continueResponse}
        onCopy={() => context.copyResponse(item.group)}
        onOpenFileChanges={context.openFileChanges}
      />
    );
  const quotedMessage = item.entryId ? context.quotedMessages.get(item.entryId) : undefined;
  const imageRequest = item.entryId ? context.requestsByUser.get(item.entryId) : undefined;
  return (
    <MessageRow
      {...(item.entryId ? { entryId: item.entryId } : {})}
      message={item.message}
      onFileLinkClick={context.openFileLink}
      {...(quotedMessage ? { quotedMessage } : {})}
      grouped={item.message.role === "assistant" && !item.streaming}
      streaming={item.streaming ?? false}
      entering={item.entering ?? false}
      pending={item.pending ?? false}
      isEditable={
        !context.active && !context.mutating && item.entryId === context.latestUserEntryId
      }
      isEditing={item.entryId === context.editingEntryId}
      {...(imageRequest ? { imageRequest } : {})}
      isMutating={context.mutating}
      {...(item.sendError
        ? {
            sendError: item.sendError,
            onRetry: () => void context.retryMessage(item.id),
            retryDisabled: context.retryDisabled,
          }
        : {})}
      {...context.editing}
    />
  );
});
