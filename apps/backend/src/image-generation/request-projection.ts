import type { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  imageEndSchema,
  imageIntentSchema,
  imageBatchResultSchema,
  type ImageRequestState,
  type ToolEntryIdentity,
} from "@meerkat/protocol";
import type { AttachmentService } from "../attachment/service.js";
import type { ImageGenerationRepository } from "./repository.js";
import type { ImageRequestReceptions, ImageReception } from "./receptions.js";
import type { ImageRequestHistory, ImageRequestHistoryRecord } from "./request-history.js";
import { ImageResultViewBudget } from "./result-view.js";
import { readImageInvocationView } from "./invocation-view.js";
import { projectImageToolRequest } from "./tool-request.js";
import {
  readImageInvocationState,
  imageInvocationItems,
  imageBatchCardResult,
  imageRequestWithInput,
} from "./invocation-state.js";

const COMPLETED_REQUEST_CACHE_LIMIT = 20;
type RequestState = Omit<ImageRequestState, "summary"> & { summary?: ImageRequestState["summary"] };
interface CachedRequestState {
  record: ImageRequestHistoryRecord | undefined;
  revision: number;
  reception: string;
  state: RequestState;
}

/** Read-only facts shared by append-indexed Hosts and scoped SQLite inspection. */
export type ImageProjectionChild =
  | { id: string; type: "message"; message: { role: string } }
  | {
      id: string;
      type: Exclude<ReturnType<SessionManager["getEntries"]>[number]["type"], "message">;
    };
export type ImageProjectionHistory = Pick<
  ImageRequestHistory,
  "refresh" | "requests" | "end" | "resultForUser" | "windowRequestIds"
> & {
  /** A product view may use a native declaration or a nested call's fixed Custom input; neither creates a new Pi message. */
  imageCall: (
    userEntryId: string,
    toolCallId?: string | null,
  ) => { id: string; arguments: Record<string, unknown>; identity?: ToolEntryIdentity } | undefined;
  children: (intentEntryId: string) => readonly ImageProjectionChild[];
};

/** Product navigation consumes structure only; unloaded readers must not fetch native bodies just to follow parents. */
type ImageProjectionNavigation = Pick<SessionManager, "getSessionId" | "getLeafId"> & {
  getEntry: (id: string) => { id: string; parentId: string | null } | undefined;
};

/** 按调用身份投影图片请求；最多缓存 20 条已终结详情，正文及恢复事实由 SQLite 保存。 */
export class ImageRequestProjection {
  private readonly completed = new Map<string, CachedRequestState>();
  private readonly knownAvailability = new Map<string, boolean>();
  private branchLeaf: string | null | undefined;
  private branchIds = new Set<string>();

  public constructor(
    private readonly manager: ImageProjectionNavigation,
    private readonly history: ImageProjectionHistory,
    private readonly receptions: Pick<ImageRequestReceptions, "get">,
    private readonly repository: Pick<ImageGenerationRepository, "runtime">,
    private readonly activeRequestId: () => string | undefined,
    private readonly files?: AttachmentService,
    private readonly readBranch?: (leafId: string | null) => ReadonlySet<string>,
  ) {}

  /** Reads one request or null; public views may defer final bodies, while control reads retain complete results. */
  public get(
    requestId: string,
    running = false,
    checkFiles = true,
    deferResults = false,
  ): ImageRequestState | null {
    this.history.refresh();
    const budget = deferResults
      ? new ImageResultViewBudget(this.repository.runtime, this.manager.getSessionId())
      : undefined;
    const state = this.projectRequest(
      requestId,
      running,
      this.branch(this.manager.getLeafId()),
      budget,
    );
    if (!state) return null;
    return this.finish(state, new Map(), checkFiles);
  }

  /** Checks a precise native identity against the incrementally maintained current branch. */
  public containsEntry(entryId: string): boolean {
    this.history.refresh();
    return this.branch(this.manager.getLeafId()).has(entryId);
  }

  private projectRequest(
    requestId: string,
    running: boolean,
    branchIds: ReadonlySet<string>,
    budget?: ImageResultViewBudget,
  ): RequestState | null {
    const state = this.read(requestId, running, budget === undefined, undefined, budget);
    if (!state) return null;
    return {
      ...state,
      onCurrentBranch: Boolean(state.userEntryId && branchIds.has(state.userEntryId)),
    };
  }

  /** Projects only a supplied history page or the latest 104 ancestors, plus the active reception. */
  public project(
    entries?: readonly { id: string }[],
    leafId = this.manager.getLeafId(),
    running = false,
    checkFiles = true,
  ): ImageRequestState[] {
    this.history.refresh();
    const ids = entries?.map((entry) => entry.id) ?? this.windowEntryIds(leafId);
    const requestIds = new Set(this.history.windowRequestIds(ids));
    const activeId = this.activeRequestId();
    if (activeId) requestIds.add(activeId);
    const branchIds = this.branch(leafId);
    const states: RequestState[] = [];
    const budget = new ImageResultViewBudget(this.repository.runtime, this.manager.getSessionId());
    for (const requestId of requestIds) {
      const state = this.projectRequest(requestId, running, branchIds, budget);
      if (!state) continue;
      states.push(state);
    }
    const availability = new Map<string, boolean>();
    return states.map((state) => this.finish(state, availability, checkFiles));
  }

  private windowEntryIds(leafId: string | null): string[] {
    const ids: string[] = [];
    let cursor = leafId;
    while (cursor !== null && ids.length < 104) {
      const entry = this.manager.getEntry(cursor);
      if (!entry) throw new Error("Image window ancestor is missing.");
      ids.push(entry.id);
      cursor = entry.parentId;
    }
    return ids;
  }

  private read(
    requestId: string,
    running: boolean,
    remember = true,
    row = this.receptions.get(requestId),
    budget?: ImageResultViewBudget,
  ): RequestState | null {
    const record = this.history.requests.get(requestId);
    const reception = JSON.stringify([
      row?.attemptId,
      row?.acceptance,
      row?.intentEntryId,
      row?.userEntryId,
      row?.toolCallId,
    ]);
    const cached = this.completed.get(requestId);
    if (
      !budget &&
      cached &&
      cached.record === record &&
      cached.revision === (record?.revision ?? 0) &&
      cached.reception === reception
    ) {
      if (remember) {
        this.completed.delete(requestId);
        this.completed.set(requestId, cached);
      }
      return cached.state;
    }
    this.completed.delete(requestId);
    let state: RequestState | null = row ? this.empty(row) : null;
    for (const entry of record?.intents ?? []) {
      const intent = imageIntentSchema.parse(entry.data);
      const user = this.history
        .children(entry.id)
        .find((candidate) => candidate.type === "message" && candidate.message.role === "user");
      if (
        !user ||
        (intent.originSessionId === this.manager.getSessionId() && row?.intentEntryId !== entry.id)
      )
        continue;
      state ??= this.empty({
        sessionId: intent.originSessionId,
        requestId,
        acceptance: "accepted",
        intentEntryId: entry.id,
        userEntryId: user.id,
        toolCallId: null,
      });
      state.request = intent.request;
      if (
        intent.originSessionId !== this.manager.getSessionId() &&
        !state.result &&
        !state.resultReference
      ) {
        state.phase = "interrupted";
        state.reasonCode = "FORK_INHERITED";
      }
      const resultEntry = this.history.resultForUser(
        user.id,
        intent.originSessionId,
        row?.toolCallId,
      );
      const deferredInvocation =
        budget && row?.toolInvocationId && running && this.activeRequestId() === state.requestId;
      const toolCall = deferredInvocation
        ? undefined
        : this.history.imageCall(user.id, row?.toolCallId);
      if (toolCall) {
        state.toolCallId = toolCall.id;
        if (toolCall.identity) state.toolIdentity = toolCall.identity;
        try {
          const storedInput: Record<string, unknown> = { ...toolCall.arguments };
          delete storedInput["count"];
          state.request = projectImageToolRequest(intent.request, storedInput);
        } catch {
          state.request = intent.request;
        }
      }
      const endEntry = this.history.end(user.id);
      if (state.acceptance !== "accepted") continue;
      if (resultEntry) {
        if (resultEntry.customIdentity) state.toolIdentity = resultEntry.customIdentity;
        const deferred = budget?.reference(resultEntry);
        if (deferred) {
          state.result = null;
          state.items = [];
          state.resultReference = deferred.reference;
          state.summary = deferred.summary;
          state.phase = deferred.phase;
          state.toolCallId = resultEntry.toolCallId;
          state.toolResultEntryId = resultEntry.id;
          continue;
        }
        const details = resultEntry.readDetails();
        state.result = imageBatchCardResult(imageBatchResultSchema.parse(details), intent.request);
        delete state.resultReference;
        delete state.summary;
        state.request = state.result.request;
        state.toolCallId = resultEntry.toolCallId;
        state.items = state.result.items;
        state.phase = state.result.outcome;
        state.toolResultEntryId = resultEntry.id;
      } else if (endEntry) {
        state.reasonCode = imageEndSchema.parse(endEntry.data).reasonCode;
        state.phase =
          state.reasonCode === "NO_TOOL_CALL"
            ? "not_generated"
            : state.reasonCode === "STOPPED"
              ? "stopped"
              : state.reasonCode === "TOOL_NOT_EXECUTED"
                ? "failed"
                : "interrupted";
      } else if (running && this.activeRequestId() === state.requestId) {
        state.phase = "running";
        if (row?.toolInvocationId) {
          if (budget) {
            const view = readImageInvocationView(
              this.repository.runtime,
              row.sessionId,
              row.toolInvocationId,
            );
            if (view) {
              state.result = null;
              delete state.resultReference;
              state.invocationReference = view.reference;
              state.toolCallId = view.reference.parent.toolCallId;
              state.toolResultEntryId = null;
              state.items = view.items;
              state.summary = view.summary;
              state.request = { ...intent.request, count: view.summary.plannedItemCount };
              continue;
            }
          } else {
            const current = readImageInvocationState(
              this.repository.runtime,
              row.sessionId,
              row.toolInvocationId,
            );
            if (current) {
              state.items = imageInvocationItems(current);
              state.request = imageRequestWithInput(current.input, intent.request);
              continue;
            }
          }
        }
        state.items = [];
      }
    }
    if (state && remember && !["receiving", "accepted", "running"].includes(state.phase)) {
      this.completed.set(requestId, { record, revision: record?.revision ?? 0, reception, state });
      if (this.completed.size > COMPLETED_REQUEST_CACHE_LIMIT) {
        const oldest = this.completed.keys().next().value;
        if (oldest !== undefined) this.completed.delete(oldest);
      }
    }
    return state;
  }

  private empty(
    row: Pick<
      ImageReception,
      "sessionId" | "requestId" | "acceptance" | "intentEntryId" | "userEntryId" | "toolCallId"
    >,
  ): RequestState {
    return {
      requestId: row.requestId,
      originSessionId: row.sessionId,
      acceptance: row.acceptance,
      phase: row.acceptance,
      reasonCode: row.acceptance === "inconsistent" ? "IMAGE_REQUEST_INCONSISTENT" : null,
      intentEntryId: row.intentEntryId,
      userEntryId: row.userEntryId,
      toolCallId: row.toolCallId,
      toolResultEntryId: null,
      onCurrentBranch: false,
      request: null,
      result: null,
      items: [],
      unavailableAttachmentIds: [],
    };
  }

  private branch(leafId: string | null): ReadonlySet<string> {
    if (this.readBranch) return this.readBranch(leafId);
    if (leafId !== this.branchLeaf) {
      const added: string[] = [];
      let cursor = leafId;
      while (cursor !== null && cursor !== this.branchLeaf) {
        const entry = this.manager.getEntry(cursor);
        if (!entry) throw new Error("Image branch ancestor is missing.");
        added.push(entry.id);
        cursor = entry.parentId;
      }
      if (cursor !== this.branchLeaf) this.branchIds.clear();
      for (const id of added) this.branchIds.add(id);
      this.branchLeaf = leafId;
    }
    return this.branchIds;
  }

  private finish(
    state: RequestState,
    availability: Map<string, boolean>,
    checkFiles = true,
  ): ImageRequestState {
    if ((state.resultReference || state.invocationReference) && state.summary)
      return { ...state, summary: state.summary };
    const itemCounts = {
      pending: 0,
      started: 0,
      succeeded: 0,
      failed: 0,
      unknown: 0,
      not_started: 0,
    };
    for (const item of state.items) itemCounts[item.state] += 1;
    const attachmentIds = new Set(
      state.items.flatMap((item) => item.images.map((image) => image.canonical.attachmentId)),
    );
    for (const id of attachmentIds)
      if (!availability.has(id)) {
        const available = checkFiles
          ? (this.files?.hasAttachmentFile(id, this.manager.getSessionId()) ?? true)
          : (this.knownAvailability.get(id) ?? true);
        availability.set(id, available);
        if (checkFiles) {
          this.knownAvailability.delete(id);
          this.knownAvailability.set(id, available);
          if (this.knownAvailability.size > 512) {
            const oldest = this.knownAvailability.keys().next().value;
            if (oldest !== undefined) this.knownAvailability.delete(oldest);
          }
        }
      }
    return {
      ...state,
      summary: {
        plannedItemCount: state.request?.count ?? 0,
        actualImageCount: state.items.reduce((count, item) => count + item.images.length, 0),
        itemCounts,
      },
      unavailableAttachmentIds: [...attachmentIds].filter((id) => !availability.get(id)),
    };
  }
}
