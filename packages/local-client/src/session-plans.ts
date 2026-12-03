import {
  executeSessionPlanRequestSchema,
  saveSessionPlanRequestSchema,
  sessionPlanResponseSchema,
  sessionPlanPageSchema,
  sessionPlanExecutionPageSchema,
  type SaveSessionPlanRequest,
  type SessionPlanDocument,
  type RunAcceptance,
} from "@meerkat/protocol";
import { request } from "./connection.js";
import { readRunAcceptance } from "./run-acceptance.js";

/** Reads one bounded metadata page; pass its opaque cursor unchanged to retain the original watermark and branch. */
export async function getSessionPlanPage(sessionId: string, cursor?: string, signal?: AbortSignal) {
  const query = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  const response = await request(
    `/api/sessions/${encodeURIComponent(sessionId)}/plans${query}`,
    signal ? { signal } : undefined,
  );
  const page = sessionPlanPageSchema.parse(await response.json());
  if (page.sessionId !== sessionId || (cursor !== undefined && page.nextCursor === cursor))
    throw new Error("Plan metadata page has an invalid scope or repeated cursor.");
  return page;
}

/** Reads one target-version proof page; false with a continuation is not proof of absence. */
export async function getSessionPlanExecutionPage(
  sessionId: string,
  planId: string,
  revision: string,
  cursor?: string,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ revision });
  if (cursor !== undefined) query.set("cursor", cursor);
  const response = await request(
    `${planPath(sessionId, planId)}/execution-status?${query}`,
    signal ? { signal } : undefined,
  );
  const page = sessionPlanExecutionPageSchema.parse(await response.json());
  if (
    page.sessionId !== sessionId ||
    page.planId !== planId ||
    page.revision !== revision ||
    (cursor !== undefined && page.nextCursor === cursor)
  )
    throw new Error("Plan execution proof has an invalid scope or repeated cursor.");
  return page;
}

/** 读取计划最新正文和版本；可取消读取，不修改会话状态。 */
export async function getSessionPlan(
  sessionId: string,
  planId: string,
  signal?: AbortSignal,
): Promise<SessionPlanDocument> {
  const response = await request(planPath(sessionId, planId), signal ? { signal } : undefined);
  const plan = sessionPlanResponseSchema.parse(await response.json()).plan;
  if (plan.id !== planId) throw new Error("Plan document has an invalid identity.");
  return plan;
}

/** 空闲时按版本保存；冲突由后端明确拒绝，不自动覆盖。 */
export async function saveSessionPlan(
  sessionId: string,
  planId: string,
  value: SaveSessionPlanRequest,
): Promise<SessionPlanDocument> {
  const response = await request(planPath(sessionId, planId), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(saveSessionPlanRequestSchema.parse(value)),
  });
  const plan = sessionPlanResponseSchema.parse(await response.json()).plan;
  if (plan.id !== planId) throw new Error("Saved plan document has an invalid identity.");
  return plan;
}

/** 提交已保存版本的实施任务；POST 失败不自动重发。 */
export async function executeSessionPlan(
  sessionId: string,
  planId: string,
  expectedRevision: string,
): Promise<RunAcceptance> {
  const response = await request(`${planPath(sessionId, planId)}/execute`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(executeSessionPlanRequestSchema.parse({ expectedRevision })),
  });
  return readRunAcceptance(response, sessionId);
}

function planPath(sessionId: string, planId: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/plans/${encodeURIComponent(planId)}`;
}
