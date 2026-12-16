import { indexBranchTools } from "@/features/session/state/session-tool-identity";
import { useMemo } from "react";
import { attachmentPlaceholder } from "@meerkat/protocol";
import type {
  ImageRequestState,
  LeadingContinuation,
  PiAssistantMessage,
  PiSessionEntry,
  SessionPlan,
} from "@meerkat/protocol";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { buildSessionBranch, type SessionToolView } from "@/features/session/state/session-store";
import { pendingUserMessageEntryId } from "@/features/session/hooks/use-pending-user-message";
import { buildResponseGroupState } from "@/features/session/state/session-continuation";
import { prepareConversationRenderItems } from "@/features/session/components/conversation/conversation-render-items";
import { quotedUserMessages } from "@/features/session/components/conversation/quoted-user-messages";
import {
  projectStreamingConversationTurn,
  extractConversationTurns,
} from "@/features/session/components/conversation/conversation-timeline";

interface SessionConversationInput {
  sessionId: string;
  entries: readonly PiSessionEntry[];
  leafId: string | null;
  leadingContinuation: LeadingContinuation | null;
  streamingMessage: PiAssistantMessage | null;
  optimisticUserMessages: SessionWorkspace["pendingUserMessages"];
  tools: Readonly<Record<string, SessionToolView>>;
  plans: readonly SessionPlan[];
  imageRequests: readonly ImageRequestState[];
  isActive: boolean;
  isContinuing: boolean;
}

/** Keeps persisted history analysis and summaries stable while only the current Assistant tail changes. */
export function useSessionConversation({
  sessionId,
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
}: SessionConversationInput) {
  const branch = useMemo(() => buildSessionBranch(entries, leafId), [entries, leafId]);
  const callIndex = useMemo(() => indexBranchTools(sessionId, branch), [sessionId, branch]);
  const groupState = useMemo(
    () => buildResponseGroupState(branch, leadingContinuation),
    [branch, leadingContinuation],
  );
  const hasStreaming = streamingMessage !== null;
  const messages = useMemo(
    () =>
      branch.flatMap((entry) =>
        entry.type === "message" ? [{ entryId: entry.id, message: entry.message }] : [],
      ),
    [branch],
  );
  const latestUserEntryId = useMemo(
    () => messages.findLast(({ message }) => message.role === "user")?.entryId,
    [messages],
  );
  const optimisticMessages = useMemo(
    () =>
      optimisticUserMessages
        .filter((pending) => !pendingUserMessageEntryId(pending, branch))
        .map((pending) => ({
          entryId: pending.id,
          message: {
            role: "user" as const,
            content: pending.attachments.length
              ? [
                  ...(pending.content ? [{ type: "text" as const, text: pending.content }] : []),
                  ...pending.attachments.map(({ id }) => ({
                    type: "text" as const,
                    text: attachmentPlaceholder(id),
                  })),
                ]
              : pending.content,
            timestamp: pending.timestamp,
          },
          pending: true,
          ...(pending.error ? { sendError: pending.error } : {}),
        })),
    [branch, optimisticUserMessages],
  );
  const conversationMessages = useMemo(
    () => [...messages, ...optimisticMessages],
    [messages, optimisticMessages],
  );
  const quotedMessages = useMemo(() => {
    const resolved = new Map(quotedUserMessages(branch));
    for (const pending of optimisticUserMessages)
      if (pending.quotedMessage) resolved.set(pending.id, pending.quotedMessage);
    return resolved;
  }, [branch, optimisticUserMessages]);
  const renderProjection = useMemo(
    () =>
      prepareConversationRenderItems(
        sessionId,
        branch,
        groupState,
        tools,
        isActive,
        isContinuing,
        optimisticMessages,
        hasStreaming,
        plans,
        imageRequests,
        callIndex,
      ),
    [
      sessionId,
      callIndex,
      branch,
      groupState,
      tools,
      isActive,
      isContinuing,
      optimisticMessages,
      hasStreaming,
      plans,
      imageRequests,
    ],
  );
  const historyItems = renderProjection.historyItems;
  const streamingItems = useMemo(
    () => renderProjection.projectStreamingTail(streamingMessage),
    [renderProjection, streamingMessage],
  );
  const lastHistoryToolRun = useMemo(
    () => historyItems.findLast((item) => item.kind === "tools" || item.kind === "message")?.id,
    [historyItems],
  );
  const currentToolRunId = isActive
    ? (streamingItems.findLast((item) => item.kind === "tools" || item.kind === "message")?.id ??
      lastHistoryToolRun)
    : undefined;

  const historyTurns = useMemo(() => {
    const turns = extractConversationTurns(
      conversationMessages,
      new Map(
        groupState.groups.flatMap((group) =>
          group.continuation ? group.items.map(({ entryId }) => [entryId, group.id] as const) : [],
        ),
      ),
      quotedMessages,
    );
    const leadingGroup = groupState.groups[0];
    if (leadingGroup?.continuation && !turns.some(({ id }) => id === leadingGroup.id)) {
      turns.unshift({
        id: leadingGroup.id,
        index: 0,
        userEntryId: "",
        userPrompt: "",
        assistantSummary: "",
      });
    }
    return turns.map((turn, index) => ({ ...turn, index }));
  }, [conversationMessages, groupState, quotedMessages]);
  const streamingTurn = useMemo(
    () => projectStreamingConversationTurn(historyTurns.at(-1), streamingMessage),
    [historyTurns, streamingMessage],
  );

  return {
    branch,
    groups: groupState.groups,
    historyItems,
    streamingItems,
    currentToolRunId,
    turns: historyTurns,
    streamingTurn,
    optimisticMessages,
    latestUserEntryId,
    quotedMessages,
  };
}
