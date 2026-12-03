import {
  listRunsResponseSchema,
  listToolInvocationsResponseSchema,
  runResponseSchema,
  runSnapshotSchema,
  runtimeEventPageSchema,
  toolApprovalDecisionSchema,
  toolApprovalResponseSchema,
  toolInvocationResponseSchema,
  toolInvocationBatchSchema,
  toolInvocationIdsSchema,
  unfinishedToolInvocationPageSchema,
  runEntryPageSchema,
  runApprovalPageSchema,
  runDraftResponseSchema,
  type ToolApprovalDecision,
} from "@meerkat/protocol";
import { request } from "./connection.js";

export { getSessionEntry } from "./session-entry-reader.js";
import { resolveSessionEntryPage } from "./session-entry-reader.js";

export interface RuntimeListOptions {
  cursor?: string;
  limit?: number;
  signal?: AbortSignal;
}
export interface ToolInvocationListOptions extends RuntimeListOptions {
  /** Omitted selects every call; null selects roots, an ID selects direct children. */
  parentInvocationId?: string | null;
}

/** Lists persisted Runs across branches; no model or tool work is started. */
export async function listSessionRuns(sessionId: string, options: RuntimeListOptions = {}) {
  return listRunsResponseSchema.parse(await read(`${sessionPath(sessionId)}/runs`, options));
}

/** Returns the saved status of an exact Session/Run identity. */
export async function getSessionRun(sessionId: string, runId: string, signal?: AbortSignal) {
  const value = await read(
    runPath(sessionId, runId),
    signal ? { signal } : {},
    new URLSearchParams({ view: "summary" }),
  );
  const snapshot = runSnapshotSchema.safeParse(value);
  return snapshot.success ? snapshot.data.run : runResponseSchema.parse(value).run;
}

/** Reads a Run's consistent control/watermark view; this requires the runtime snapshot protocol. */
export async function getSessionRunSnapshot(
  sessionId: string,
  runId: string,
  signal?: AbortSignal,
) {
  const snapshot = runSnapshotSchema.parse(
    await read(runPath(sessionId, runId), signal ? { signal } : {}),
  );
  return {
    ...snapshot,
    entries: await resolveSessionEntryPage(sessionId, snapshot.entries, signal),
  };
}

/** Reads native bodies for this Run; pass the returned record cursor as afterId for the next page. */
export async function getRunEntries(
  sessionId: string,
  runId: string,
  afterId = "0",
  options: Omit<RuntimeListOptions, "cursor"> = {},
) {
  const page = runEntryPageSchema.parse(
    await read(`${runPath(sessionId, runId)}/entries`, options, new URLSearchParams({ afterId })),
  );
  return resolveSessionEntryPage(sessionId, page, options.signal);
}

/** Lists persisted approval summaries without loading each call's input/result detail. */
export async function listRunToolApprovals(
  sessionId: string,
  runId: string,
  options: RuntimeListOptions = {},
) {
  return runApprovalPageSchema.parse(
    await read(`${runPath(sessionId, runId)}/tool-approvals`, options),
  );
}

/** Reads one pinned unfinished-response page; its cursor is independent from SSE and native Entry cursors. */
export async function getRunDraft(
  sessionId: string,
  runId: string,
  options: Omit<RuntimeListOptions, "limit"> = {},
) {
  const { draft } = runDraftResponseSchema.parse(
    await read(`${runPath(sessionId, runId)}/draft`, options),
  );
  if (draft && (draft.sessionId !== sessionId || draft.runId !== runId))
    throw new Error("Draft page belongs to another Run.");
  return draft;
}

/** Cancels one specific Run and waits for durable local finalization; POST is never retried. */
export async function cancelSessionRun(sessionId: string, runId: string) {
  const response = await request(`${runPath(sessionId, runId)}/cancel`, { method: "POST" });
  return runResponseSchema.parse(await response.json()).run;
}

/** Stops only manual compaction; stale calls never abort a subsequent Run or create an executor. */
export async function cancelSessionCompaction(sessionId: string): Promise<void> {
  await request(`${sessionPath(sessionId)}/compact/cancel`, { method: "POST" });
}

/** Lists one bounded call page; result/input bodies are loaded through the separate detail API. */
export async function listRunToolInvocations(
  sessionId: string,
  runId: string,
  options: ToolInvocationListOptions = {},
) {
  const query = new URLSearchParams();
  if (options.parentInvocationId !== undefined)
    query.set("parentInvocationId", options.parentInvocationId ?? "null");
  return listToolInvocationsResponseSchema.parse(
    await read(`${runPath(sessionId, runId)}/tool-invocations`, options, query),
  );
}

/** Pages only unfinished controls, ordered by internal ID; new starts are delivered by the already-open event stream. */
export async function listUnfinishedRunToolInvocations(
  sessionId: string,
  runId: string,
  options: RuntimeListOptions = {},
) {
  const page = unfinishedToolInvocationPageSchema.parse(
    await read(
      `${runPath(sessionId, runId)}/tool-invocations`,
      options,
      new URLSearchParams({ view: "unfinished" }),
    ),
  );
  if (page.toolInvocations.some((call) => call.sessionId !== sessionId || call.runId !== runId))
    throw new Error("Unfinished call page changed scope.");
  return page;
}

/** 按明确的原生正文关联读取工具输入和结果。 */
export async function getSessionToolInvocation(
  sessionId: string,
  id: string,
  signal?: AbortSignal,
) {
  return toolInvocationResponseSchema.parse(
    await read(
      `${sessionPath(sessionId)}/tool-invocations/${encodeURIComponent(id)}`,
      signal ? { signal } : {},
    ),
  ).toolInvocation;
}

/** Reads at most 32 exact call summaries at one watermark, independently of input/result body loading. */
export async function getSessionToolInvocationSummaries(
  sessionId: string,
  input: readonly string[],
  signal?: AbortSignal,
) {
  const ids = [...new Set(toolInvocationIdsSchema.parse(input))];
  const query = new URLSearchParams(ids.map((id) => ["id", id]));
  const batch = toolInvocationBatchSchema.parse(
    await read(`${sessionPath(sessionId)}/tool-invocations`, signal ? { signal } : {}, query),
  );
  if (
    batch.toolInvocations.length !== ids.length ||
    new Set(batch.toolInvocations.map((call) => call.id)).size !== ids.length ||
    batch.toolInvocations.some((call) => call.sessionId !== sessionId || !ids.includes(call.id))
  )
    throw new Error("Invocation metadata batch changed its identity scope.");
  if (
    new Set(batch.bindings.map((binding) => binding.invocationId)).size !== batch.bindings.length ||
    batch.bindings.some((binding) => !ids.includes(binding.invocationId)) ||
    batch.toolInvocations.some(
      (call) =>
        call.runId !== null && !batch.bindings.some((binding) => binding.invocationId === call.id),
    )
  )
    throw new Error("Invocation metadata batch lost its body locators.");
  return batch;
}

/** Saves approve/reject against a live durable approval; repeating a saved decision grants no new permit. */
export async function decideSessionToolApproval(
  sessionId: string,
  id: string,
  decision: ToolApprovalDecision,
) {
  const response = await request(
    `${sessionPath(sessionId)}/tool-approvals/${encodeURIComponent(id)}/decision`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(toolApprovalDecisionSchema.parse(decision)),
    },
  );
  return toolApprovalResponseSchema.parse(await response.json()).approval;
}

/** Replays a Run's committed public events after its decimal sequence cursor. */
export async function getRunEvents(
  sessionId: string,
  runId: string,
  afterSeq = "0",
  options: Omit<RuntimeListOptions, "cursor"> = {},
) {
  return runtimeEventPageSchema.parse(
    await read(`${runPath(sessionId, runId)}/events`, options, new URLSearchParams({ afterSeq })),
  );
}

/** Replays Session events by database record ID, independently of Pi Entry IDs. */
export async function getSessionRuntimeEvents(
  sessionId: string,
  afterId = "0",
  options: Omit<RuntimeListOptions, "cursor"> = {},
) {
  return runtimeEventPageSchema.parse(
    await read(`${sessionPath(sessionId)}/events`, options, new URLSearchParams({ afterId })),
  );
}

async function read(path: string, options: RuntimeListOptions, query = new URLSearchParams()) {
  if (options.cursor !== undefined) query.set("cursor", options.cursor);
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  const suffix = query.toString();
  const response = await request(`${path}${suffix ? `?${suffix}` : ""}`, {
    headers: { accept: "application/json" },
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return response.json() as Promise<unknown>;
}

function sessionPath(sessionId: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}`;
}
function runPath(sessionId: string, runId: string): string {
  return `${sessionPath(sessionId)}/runs/${encodeURIComponent(runId)}`;
}
