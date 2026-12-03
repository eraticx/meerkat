import { useCallback, useMemo } from "react";

import {
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "@/components/ui/message-scroller";
import { ConversationTimeline, type ConversationTurn } from "./conversation-timeline";
import { ScrollToBottomButton } from "./scroll-to-bottom-button";
import type { ConversationRenderItem } from "./conversation-render-items";

/** 把实际可见条目映射回业务轮次，续写的占位标记定位到其后首个有内容的条目。 */
function indexConversationTurns(
  items: readonly ConversationRenderItem[],
  userTurns: ReadonlyMap<string, string>,
  previousTurn?: string,
) {
  let currentTurn = previousTurn;
  const turnByRow = new Map<string, string>();
  const rowByTurn = new Map<string, string>();
  for (const item of items) {
    if (item.kind === "anchor") currentTurn = item.id;
    else if (item.kind === "message" && item.message.role === "user")
      currentTurn = userTurns.get(item.id) ?? item.id;
    if (!currentTurn) continue;
    turnByRow.set(item.id, currentTurn);
    if (item.kind !== "anchor" && !rowByTurn.has(currentTurn)) rowByTurn.set(currentTurn, item.id);
  }
  return { turnByRow, rowByTurn, lastTurn: currentTurn };
}

/**
 * 通过 Scroller 的可见条目驱动时间轴与返回入口；正文列表不订阅每次滚动。
 * 历史映射与流式尾部独立计算，时间轴跳转与恢复跟随均交给调用方的统一滚动入口。
 */
export function ConversationNavigation({
  turns,
  streamingTurn,
  historyItems,
  streamingItems,
  onSelectMessage,
  onReturnLatest,
  avoidTaskBadge,
}: {
  readonly turns: readonly ConversationTurn[];
  readonly streamingTurn: ConversationTurn | null;
  readonly historyItems: readonly ConversationRenderItem[];
  readonly streamingItems: readonly ConversationRenderItem[];
  readonly onSelectMessage: (id: string) => boolean;
  readonly onReturnLatest: () => void;
  readonly avoidTaskBadge: boolean;
}) {
  const { visibleMessageIds, currentAnchorId } = useMessageScrollerVisibility();
  const { end } = useMessageScrollerScrollable();
  const userTurns = useMemo(
    () => new Map(turns.map((turn) => [turn.userEntryId, turn.id])),
    [turns],
  );
  const history = useMemo(
    () => indexConversationTurns(historyItems, userTurns),
    [historyItems, userTurns],
  );
  const streaming = useMemo(
    () => indexConversationTurns(streamingItems, userTurns, history.lastTurn),
    [streamingItems, userTurns, history.lastTurn],
  );
  const activeTurnIds = useMemo(
    () => [
      ...new Set(
        (visibleMessageIds.length
          ? visibleMessageIds
          : currentAnchorId
            ? [currentAnchorId]
            : []
        ).flatMap((id) => streaming.turnByRow.get(id) ?? history.turnByRow.get(id) ?? []),
      ),
    ],
    [visibleMessageIds, currentAnchorId, streaming.turnByRow, history.turnByRow],
  );
  const selectTurn = useCallback(
    (turn: ConversationTurn) => {
      const id = history.rowByTurn.get(turn.id) ?? streaming.rowByTurn.get(turn.id);
      if (id) onSelectMessage(id);
    },
    [history.rowByTurn, streaming.rowByTurn, onSelectMessage],
  );
  return (
    <>
      {end ? (
        <ScrollToBottomButton onClick={onReturnLatest} avoidTaskBadge={avoidTaskBadge} />
      ) : null}
      <ConversationTimeline
        turns={turns}
        streamingTurn={streamingTurn}
        activeTurnIds={activeTurnIds}
        onSelectTurn={selectTurn}
      />
    </>
  );
}
