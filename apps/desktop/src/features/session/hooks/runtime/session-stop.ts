import { cancelSessionCompaction, cancelSessionRun } from "@meerkat/local-client";
import type { SessionView } from "@/features/session/state/session-store";

/** 停止明确的 Run；无活动 Run 时同时结束手动压缩。 */
export async function stopSessionView(
  sessionId: string,
  view: SessionView | undefined,
): Promise<void> {
  if (!view) return;
  const target = view.activeRun ?? view.acceptedRun;
  if (target) await cancelSessionRun(sessionId, target.id);
  if (!view.activeRun) await cancelSessionCompaction(sessionId);
}
