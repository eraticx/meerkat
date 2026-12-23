import { useEffect, useRef } from "react";
import type { PiSessionEntry } from "@meerkat/protocol";
import { needsContinuationHistory } from "@/features/session/state/session-continuation";

/** 分页补全被截断的回复轮次；同一历史游标最多自动请求一次，阅读保位交给消息 Scroller。 */
export function useContinuationHistory({
  branch,
  isActive,
  hasOlderHistory,
  isLoadingHistory,
  onLoadHistory,
}: {
  readonly branch: readonly PiSessionEntry[];
  readonly isActive: boolean;
  readonly hasOlderHistory: boolean;
  readonly isLoadingHistory: boolean;
  readonly onLoadHistory: () => Promise<boolean>;
}) {
  const attemptedHistory = useRef<string | null>(null);
  useEffect(() => {
    const cursor = branch[0]?.id;
    if (
      !isActive &&
      !isLoadingHistory &&
      hasOlderHistory &&
      cursor &&
      attemptedHistory.current !== cursor &&
      needsContinuationHistory(branch)
    ) {
      attemptedHistory.current = cursor;
      void onLoadHistory();
    }
  }, [branch, hasOlderHistory, isActive, isLoadingHistory, onLoadHistory]);
}
