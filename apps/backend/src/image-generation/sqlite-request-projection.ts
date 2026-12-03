import {
  IMAGE_GENERATION_TOOL,
  imageEndSchema,
  imageIntentSchema,
  imageReceptionSchema,
  type ToolEntryIdentity,
  type ImageReception,
  type ImageRequestState,
} from "@meerkat/protocol";
import type { AttachmentService } from "../attachment/service.js";
import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";
import { inconsistent } from "../session/runtime/runtime-sql.js";
import { ImageRequestProjection } from "./request-projection.js";
import { ImageRequestAncestry } from "./request-ancestry.js";
import type { ImageRequestHistory, ImageRequestHistoryRecord } from "./request-history.js";
import type { ImageResultRecord } from "./result-record.js";
import {
  SqliteImageRequestQueries,
  type ImageRequestUser,
  type NativeCustomEntry,
} from "./sqlite-request-queries.js";
import { SqliteCustomImageQueries } from "./sqlite-custom-image.js";

type ImageCall = NonNullable<ReturnType<ImageRequestHistory["imageCall"]>>;

/**
 * Cold image inspection reuses the product projector with only selected request facts.
 * It never constructs Pi or retains a Session-wide body cache; fork facts resolve in the destination Session.
 * Callers hold storage.readView() across selection and projection so all identities share one read view.
 */
export class SqliteImageRequestProjection {
  private readonly queries: SqliteImageRequestQueries;
  private readonly custom: SqliteCustomImageQueries;
  private readonly records = new Map<string, ImageRequestHistoryRecord>();
  private readonly receptions = new Map<string, ImageReception>();
  private readonly users = new Map<string, ImageRequestUser[]>();
  private readonly calls = new Map<string, ImageCall[]>();
  private readonly resultsByUser = new Map<string, ImageResultRecord>();
  private readonly ends = new Map<string, NativeCustomEntry>();
  private readonly userAncestries = new Map<string, ImageRequestAncestry>();
  private readonly window = new Set<string>();
  private branchIds: ReadonlySet<string> | undefined;
  private readonly projection: ImageRequestProjection;

  public constructor(
    private readonly storage: SessionRuntimeStorage,
    private readonly sessionId: string,
    private readonly leafId: string | null,
    files: AttachmentService,
    private readonly readBranch?: () => ReadonlySet<string>,
  ) {
    this.queries = new SqliteImageRequestQueries(storage, sessionId);
    this.custom = new SqliteCustomImageQueries(storage, sessionId, (id) => this.queries.entry(id));
    this.projection = new ImageRequestProjection(
      {
        getSessionId: () => sessionId,
        getLeafId: () => leafId,
        getEntry: (id) => this.queries.native.identity(sessionId, id),
      },
      {
        refresh: () => undefined,
        requests: this.records,
        children: (id) => this.users.get(id) ?? [],
        imageCall: (id, callId) =>
          callId ? this.calls.get(id)?.find((call) => call.id === callId) : this.calls.get(id)?.[0],
        end: (id) => this.ends.get(id),
        resultForUser: (userId, originSessionId, toolCallId) =>
          this.resultsByUser.get(JSON.stringify([userId, originSessionId, toolCallId ?? null])),
        windowRequestIds: () => this.window,
      },
      { get: (id) => this.receptions.get(id) ?? null },
      { runtime: storage },
      () => undefined,
      files,
      () => this.branch(),
    );
  }

  /** Reads one request by indexed metadata and invocation/native identities, including inherited history. */
  public get(requestId: string): ImageRequestState | null {
    this.load(requestId);
    if (!this.records.get(requestId)?.intents.length && !this.receptions.has(requestId))
      return null;
    return this.withRunOutcome(this.projection.get(requestId, false, true, true));
  }

  /** Projects only requests intersecting a supplied native window; an older leading User is identified structurally. */
  public project(entries: readonly { id: string }[]): ImageRequestState[] {
    const first = entries[0];
    if (first)
      for (const link of this.queries.native.ancestors(this.sessionId, first.id)) {
        if (link.type === "message" && link.role === "user") {
          const requestId = link.parentId ? this.queries.intentRequestId(link.parentId) : null;
          if (requestId) this.window.add(requestId);
          break;
        }
      }
    for (const requestId of this.queries.windowRequestIds(entries.map((entry) => entry.id)))
      this.window.add(requestId);
    for (const requestId of this.window) this.load(requestId);
    return this.window.size
      ? this.projection
          .project(entries, this.leafId)
          .map((state) => this.withRunOutcome(state) ?? state)
      : [];
  }

  /** A saved terminal Run closes a no-result page view without fabricating an Entry or execution fact. */
  private withRunOutcome(state: ImageRequestState | null): ImageRequestState | null {
    if (
      !state ||
      state.phase !== "accepted" ||
      state.originSessionId !== this.sessionId ||
      !state.userEntryId
    )
      return state;
    const run = this.storage.getRun(this.sessionId, state.userEntryId);
    if (!run?.finishedAt) return state;
    const stopped = run.status === "cancelled" || this.receptions.get(state.requestId)?.stopped;
    const reasonCode = stopped
      ? "STOPPED"
      : state.toolCallId
        ? "TOOL_NOT_EXECUTED"
        : run.status === "completed"
          ? "NO_TOOL_CALL"
          : run.status === "failed"
            ? "MODEL_FAILED_BEFORE_TOOL"
            : "BACKEND_RESTARTED";
    return {
      ...state,
      reasonCode,
      phase:
        reasonCode === "STOPPED"
          ? "stopped"
          : reasonCode === "NO_TOOL_CALL"
            ? "not_generated"
            : reasonCode === "TOOL_NOT_EXECUTED"
              ? "failed"
              : "interrupted",
    };
  }

  private branch(): ReadonlySet<string> {
    this.branchIds ??=
      this.readBranch?.() ??
      new Set(
        [...this.queries.native.ancestors(this.sessionId, this.leafId)].map((link) => link.id),
      );
    return this.branchIds;
  }

  private belongsToUser(entryId: string, userId: string): boolean {
    const ancestry = this.userAncestries.get(userId);
    if (!ancestry) throw inconsistent("图片用户缺少已选择的祖先证明范围。");
    return ancestry.contains(entryId, userId);
  }

  private load(requestId: string): void {
    if (this.records.has(requestId)) return;
    const receipts = this.queries
      .receptions(requestId)
      .map((entry) => ({ entry, value: imageReceptionSchema.parse(entry.data) }));
    const consumptions = new Map<string, (typeof receipts)[number]>();
    let local: ImageReception | undefined;
    for (const receipt of receipts) {
      const value = receipt.value;
      if (value.sessionId === this.sessionId) local = value;
      const key = JSON.stringify([value.sessionId, value.intentEntryId, value.userEntryId]);
      // Preserve the original first consumed fact; later stop/status facts do not rebind execution.
      if (value.toolCallId !== null && !consumptions.has(key)) consumptions.set(key, receipt);
    }
    if (local) this.receptions.set(requestId, local);
    const intents = this.queries.intents(requestId, local?.intentEntryId ?? null);
    for (const entry of this.queries.ends(requestId)) {
      const end = imageEndSchema.parse(entry.data);
      if (!this.ends.has(end.userEntryId)) this.ends.set(end.userEntryId, entry);
    }
    const results: ImageResultRecord[] = [];
    const record: ImageRequestHistoryRecord = { intents, results, revision: 0 };
    this.records.set(requestId, record);
    const userIds = new Set<string>();
    for (const intentEntry of intents) {
      const users = this.queries.users(intentEntry.id);
      this.users.set(intentEntry.id, users);
      for (const user of users) userIds.add(user.id);
    }
    const ancestry = new ImageRequestAncestry(userIds, (id) =>
      this.queries.native.ancestors(this.sessionId, id),
    );
    for (const id of userIds) this.userAncestries.set(id, ancestry);
    for (const intentEntry of intents) {
      const intent = imageIntentSchema.parse(intentEntry.data);
      const users = this.users.get(intentEntry.id) ?? [];
      for (const user of users) {
        const consumed = consumptions.get(
          JSON.stringify([intent.originSessionId, intentEntry.id, user.id]),
        );
        if (consumed?.value.toolCallId)
          this.loadConsumed(user.id, consumed.entry, consumed.value, results);
      }
    }
    this.indexResults(results, ancestry);
  }

  /** Distributes each result once to its proven Users; both declaration lookup and product reads reuse these indexes. */
  private indexResults(
    results: readonly ImageResultRecord[],
    ancestry: ImageRequestAncestry,
  ): void {
    for (const result of results) {
      for (const userId of ancestry.usersFor(result.id)) {
        if (!this.calls.get(userId)?.some((call) => call.id === result.toolCallId)) continue;
        for (const toolCallId of [null, result.toolCallId]) {
          const key = JSON.stringify([userId, result.originSessionId, toolCallId]);
          if (!this.resultsByUser.has(key)) this.resultsByUser.set(key, result);
        }
      }
    }
  }

  private loadConsumed(
    userId: string,
    receiptEntry: NativeCustomEntry,
    receipt: ImageReception,
    results: ImageResultRecord[],
  ): void {
    if (!receipt.toolInvocationId || !receipt.toolCallId)
      throw inconsistent("图片消费缺少调用身份。");
    if (receipt.sessionId === this.sessionId) {
      const call = this.storage.getInvocation(this.sessionId, receipt.toolInvocationId);
      if (!call || call.runId === null) throw inconsistent("本地图片消费缺少正式调用记录。");
      if (
        call.runId !== userId ||
        call.toolCallId !== receipt.toolCallId ||
        call.toolName !== IMAGE_GENERATION_TOOL
      )
        throw inconsistent("图片接收事实与当前调用不匹配。");
      const identity: ToolEntryIdentity = {
        version: 1,
        sessionId: call.sessionId,
        runId: call.runId,
        invocationId: call.id,
        messageId: call.messageId,
        toolCallId: call.toolCallId,
      };
      if (call.parentInvocationId === null)
        this.rememberCall(userId, call.messageId, call.toolCallId);
      else {
        const input =
          this.storage.binding(this.sessionId, call.id, "tool.input_committed") ??
          this.storage.binding(this.sessionId, call.id, "tool.created");
        if (
          !input ||
          input.runId !== call.runId ||
          !(input.type === "tool.created" || input.type === "tool.input_committed") ||
          input.data.messageId !== call.messageId ||
          input.data.toolCallId !== call.toolCallId
        )
          throw inconsistent("嵌套图片输入关联不一致。");
        this.rememberInput(
          userId,
          call.toolCallId,
          this.custom.input(input.data.entryId, identity),
          identity,
        );
      }
      const binding = this.storage.binding(this.sessionId, call.id, "tool.result_committed");
      if (binding) {
        if (binding.type !== "tool.result_committed") throw inconsistent("图片结果关联类型不符。");
        if (
          binding.runId !== call.runId ||
          binding.data.messageId !== call.messageId ||
          binding.data.toolCallId !== call.toolCallId
        )
          throw inconsistent("图片结果关联的消息级身份不一致。");
        if (call.parentInvocationId === null) {
          const result = this.queries.result(binding.data.entryId, call);
          if (result && result.originSessionId !== receipt.sessionId)
            throw inconsistent("图片根调用结果来源不一致。");
          if (result) this.rememberResult(results, result);
        } else {
          const result = this.custom.result(binding.data.entryId, identity);
          if (result) this.rememberResult(results, result);
        }
      }
      return;
    }
    // A fork copies native facts, while invocation controls remain in the source Session.
    const assistant = this.queries.assistantIdBefore(receiptEntry.id);
    if (!assistant || !this.belongsToUser(assistant, userId))
      throw inconsistent("继承图片消费缺少所属 Assistant。");
    const declaration = this.queries.imageCall(assistant, receipt.toolCallId);
    if (declaration) {
      this.rememberInput(userId, declaration.id, declaration.arguments);
      const result = this.queries.inheritedResult(
        assistant,
        receipt.toolCallId,
        receipt.sessionId,
        this.branch(),
      );
      if (result) this.rememberResult(results, result);
      return;
    }
    const identity: ToolEntryIdentity = {
      version: 1,
      sessionId: receipt.sessionId,
      runId: userId,
      invocationId: receipt.toolInvocationId,
      messageId: assistant,
      toolCallId: receipt.toolCallId,
    };
    const input = this.custom.inputBefore(receiptEntry.id, identity);
    if (!input) throw inconsistent("继承的嵌套图片调用缺少固定 Custom 输入。");
    this.rememberInput(userId, receipt.toolCallId, this.custom.input(input, identity), identity);
    const result = this.custom.inheritedResult(identity, this.branch());
    if (result) this.rememberResult(results, result);
  }

  private rememberCall(userId: string, messageId: string, toolCallId: string): void {
    const call = this.queries.imageCall(messageId, toolCallId);
    if (!call) throw inconsistent("图片调用的 Assistant 声明缺失。");
    this.rememberInput(userId, call.id, call.arguments);
  }

  private rememberInput(
    userId: string,
    toolCallId: string,
    input: Record<string, unknown>,
    identity?: ToolEntryIdentity,
  ): void {
    const known = this.calls.get(userId) ?? [];
    if (!known.some((candidate) => candidate.id === toolCallId))
      known.push({ id: toolCallId, arguments: input, ...(identity ? { identity } : {}) });
    this.calls.set(userId, known);
  }

  private rememberResult(results: ImageResultRecord[], result: ImageResultRecord): void {
    if (!results.some((candidate) => candidate.id === result.id)) results.push(result);
  }
}
