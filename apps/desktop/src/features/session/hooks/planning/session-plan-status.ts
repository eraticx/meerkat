import { getSessionPlanExecutionPage } from "@meerkat/local-client";

/** Completes only one requested version's proof; retains one page and aborts on Session/branch changes. */
export async function checkSessionPlanExecution(
  sessionId: string,
  planId: string,
  revision: string,
  leafId: string | null,
  signal: AbortSignal,
): Promise<boolean> {
  let cursor: string | undefined;
  let watermark: string | null = null;
  while (true) {
    signal.throwIfAborted();
    const page = await getSessionPlanExecutionPage(sessionId, planId, revision, cursor, signal);
    signal.throwIfAborted();
    if (page.leafId !== leafId || (watermark !== null && page.atRecordId !== watermark))
      throw new Error("会话分支已变化，请重新加载计划。");
    watermark = page.atRecordId;
    if (page.accepted) return true;
    if (page.nextCursor === null) return false;
    cursor = page.nextCursor;
  }
}
