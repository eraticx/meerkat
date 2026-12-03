import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  IMAGE_GENERATION_TOOL,
  ATTACHMENT_ENTRY_TYPE,
  attachmentManifestSchema,
  IMAGE_REQUEST_ABANDONED,
  IMAGE_REQUEST_END,
  IMAGE_REQUEST_INTENT,
  IMAGE_REQUEST_RECEPTION,
  imageAbandonedSchema,
  imageEndSchema,
  imageIntentSchema,
  imageReceptionSchema,
  imageBatchResultSchema,
  TOOL_RESULT_ENTRY_TYPE,
  TOOL_INPUT_ENTRY_TYPE,
  imageBatchInputSchema,
  imageCustomToolBody,
  toolEntryIdentitySchema,
  imageCustomResultDetails,
  type ImageReception,
  type ToolEntryIdentity,
} from "@meerkat/protocol";
import { ImageRequestAncestry } from "./request-ancestry.js";
import { runtimeBranch, sessionEntry } from "../session/history/session-history.js";
import {
  imageResultRecord,
  customImageResultRecord,
  type ImageResultRecord,
} from "./result-record.js";

const RESULT_REQUEST_CACHE_LIMIT = 20;
const RESULT_QUERY_CACHE_LIMIT = 256;
type CustomEntry = Extract<SessionEntry, { type: "custom" }>;
type ImageCall = { id: string; arguments: Record<string, unknown>; identity?: ToolEntryIdentity };

interface ImageUserLineage {
  id: string;
  order: number;
  parent: ImageUserLineage | null;
}

interface ImageResultIndex {
  ancestry: ImageRequestAncestry;
  processed: number;
  results: Map<string, ImageResultRecord[]>;
  matches: Map<string, { checked: number; result: ImageResultRecord | undefined }>;
}

/** 只索引历史 Entry 引用与关联；结果详情由投影按需解析。 */
export interface ImageRequestHistoryRecord {
  readonly intents: CustomEntry[];
  readonly results: ImageResultRecord[];
  revision: number;
}

/** 图片请求的可重建关联索引；普通追加只更新受影响的请求，不重复扫描历史。 */
export class ImageRequestHistory {
  /** 只证明编辑来源的消息分支，不持有文件或驱动文件回收。 */
  private readonly attachmentManifests = new Map<string, Set<string>>();
  public readonly requests = new Map<string, ImageRequestHistoryRecord>();
  public readonly abandoned = new Set<string>();
  public readonly unsettled = new Set<string>();
  public readonly receptions = new Map<string, ImageReception>();
  private readonly consumptions = new Map<string, ImageReception>();
  private readonly childrenByIntent = new Map<string, SessionEntry[]>();
  private readonly userByEntry = new Map<string, string | null>();
  private readonly requestByUser = new Map<string, string>();
  private readonly entriesByUser = new Map<string, SessionEntry[]>();
  private readonly endsByUser = new Map<string, CustomEntry>();
  private readonly usersByRequest = new Map<string, Set<string>>();
  private readonly requestsByEntry = new Map<string, string>();
  private readonly callsByUser = new Map<string, ImageCall[]>();
  private readonly callsByAssistant = new Map<string, ImageCall[]>();
  private readonly consumedCallsByUser = new Map<string, ImageCall>();
  private readonly customInputs = new Map<string, CustomEntry>();
  // Ordinary Entries share their parent's immutable image-User lineage, including across normal User messages.
  private readonly imageLineages = new Map<string, ImageUserLineage>();
  private readonly resultIndexes = new Map<ImageRequestHistoryRecord, ImageResultIndex>();
  private readonly receiving = new Set<string>();
  private entryCount = 0;
  private sessionId: string;

  public constructor(private readonly manager: SessionManager) {
    this.sessionId = manager.getSessionId();
    this.reset();
  }

  /** Rebuilds only the latest resident turn; archive inspection uses SQLite projections. */
  public reset(): void {
    for (const map of [
      this.attachmentManifests,
      this.requests,
      this.receptions,
      this.consumptions,
      this.childrenByIntent,
      this.userByEntry,
      this.requestByUser,
      this.entriesByUser,
      this.endsByUser,
      this.usersByRequest,
      this.requestsByEntry,
      this.callsByUser,
      this.callsByAssistant,
      this.consumedCallsByUser,
      this.customInputs,
      this.imageLineages,
      this.resultIndexes,
    ])
      map.clear();
    this.abandoned.clear();
    this.unsettled.clear();
    this.receiving.clear();
    this.entryCount = 0;
    const resident = runtimeBranch(this.manager);
    const latestUser = resident.findLastIndex(
      (entry) => entry.type === "message" && entry.message.role === "user",
    );
    let start = latestUser;
    if (start >= 0) {
      while (start > 0) {
        const previous = resident[start - 1];
        if (
          previous?.type !== "custom" ||
          ![ATTACHMENT_ENTRY_TYPE, IMAGE_REQUEST_INTENT].includes(previous.customType)
        )
          break;
        start -= 1;
      }
      for (const entry of resident.slice(start)) this.add(entry);
    }
    this.entryCount = this.manager.getEntryCount();
  }

  /** 检查追加观察器完整性；遗漏或身份变化使 Host 失效，不补扫历史后继续执行。 */
  public refresh(): void {
    if (
      this.sessionId !== this.manager.getSessionId() ||
      this.manager.getEntryCount() !== this.entryCount
    )
      throw new Error("Image request index missed a captured append; reload the Host.");
  }

  /** 按公开追加捕获顺序更新索引；外层批次可以仍有尚未捕获的其他条目。 */
  public appended(entry: SessionEntry): void {
    if (
      this.sessionId !== this.manager.getSessionId() ||
      this.manager.getEntryCount() <= this.entryCount
    )
      throw new Error("Image request index received an invalid append boundary.");
    this.add(entry);
  }

  /** 返回 intent 的直接子 Entry，供接收校验使用；不把间接后代当作用户消息。 */
  public children(intentEntryId: string): readonly SessionEntry[] {
    return this.childrenByIntent.get(intentEntryId) ?? [];
  }

  /** 返回包含该附件的消息清单身份；随追加增量更新，文件生命周期由会话决定。 */
  public attachmentEntries(id: string): Iterable<string> {
    this.refresh();
    return this.attachmentManifests.get(id) ?? [];
  }

  /** 返回最近 User Entry 属于指定图片请求的后代，供工具关联和收尾使用。 */
  public descendants(userEntryId: string): readonly SessionEntry[] {
    return this.entriesByUser.get(userEntryId) ?? [];
  }

  /** 按用户消息直接定位请求 ID；普通用户消息没有图片请求关联。 */
  public requestId(userEntryId: string): string | undefined {
    return this.requestByUser.get(userEntryId);
  }

  /** Selects only requests touching the supplied page, plus receptions not yet attached to a User. */
  public windowRequestIds(entryIds: readonly string[]): ReadonlySet<string> {
    const requests = new Set(this.receiving);
    for (const id of entryIds) {
      const userId = this.userByEntry.get(id);
      const requestId =
        this.requestsByEntry.get(id) ?? (userId ? this.requestByUser.get(userId) : undefined);
      if (requestId) requests.add(requestId);
    }
    return requests;
  }

  /** Reads an append-indexed declaration; never scans every response Entry to find its tool block. */
  public imageCall(userEntryId: string, toolCallId?: string | null): ImageCall | undefined {
    const consumed = this.consumedCallsByUser.get(userEntryId);
    if (consumed) return !toolCallId || consumed.id === toolCallId ? consumed : undefined;
    const calls = this.callsByUser.get(userEntryId);
    return toolCallId ? calls?.find((call) => call.id === toolCallId) : calls?.[0];
  }

  /** Identifies the nearest image User through the append index, including steer changes. */
  public currentUserId(): string | null {
    const leaf = this.manager.getLeafId();
    return leaf ? (this.userByEntry.get(leaf) ?? null) : null;
  }

  /** Resolves the exact persisted page/call consumption, also for fork-inherited history. */
  public consumption(sessionId: string, requestId: string): ImageReception | undefined {
    return this.consumptions.get(JSON.stringify([sessionId, requestId]));
  }

  /** 返回首个终结 Entry；历史重复终结记录不会覆盖原事实。 */
  public end(userEntryId: string): CustomEntry | undefined {
    return this.endsByUser.get(userEntryId);
  }

  /** Returns the first origin/call-matching result under this User; only newly appended results are indexed. */
  public resultForUser(
    userId: string,
    originSessionId: string,
    toolCallId?: string | null,
  ): ImageResultRecord | undefined {
    const requestId = this.requestByUser.get(userId);
    const record = requestId ? this.requests.get(requestId) : undefined;
    if (!record || !requestId) return undefined;
    let index = this.resultIndexes.get(record);
    if (!index) {
      const users = this.usersByRequest.get(requestId);
      const firstUser = users?.values().next().value;
      const first = firstUser ? this.imageLineages.get(firstUser) : undefined;
      if (!users || !first) throw new Error("Image request has no indexed User ancestry.");
      const firstOrder = first.order;
      index = {
        ancestry: new ImageRequestAncestry(users, (id) => this.imageAncestors(id, firstOrder)),
        processed: 0,
        results: new Map(),
        matches: new Map(),
      };
    }
    this.resultIndexes.delete(record);
    this.resultIndexes.set(record, index);
    if (this.resultIndexes.size > RESULT_REQUEST_CACHE_LIMIT) {
      const oldest = this.resultIndexes.keys().next().value;
      if (oldest) this.resultIndexes.delete(oldest);
    }
    while (index.processed < record.results.length) {
      const result = record.results[index.processed];
      if (!result) throw new Error("Image result index contains an invalid result.");
      for (const callId of [null, result.toolCallId]) {
        const key = JSON.stringify([result.originSessionId, callId]);
        const results = index.results.get(key) ?? [];
        results.push(result);
        index.results.set(key, results);
      }
      index.processed += 1;
    }
    const key = JSON.stringify([userId, originSessionId, toolCallId ?? null]);
    const match = index.matches.get(key) ?? { checked: 0, result: undefined };
    index.matches.delete(key);
    index.matches.set(key, match);
    if (index.matches.size > RESULT_QUERY_CACHE_LIMIT) {
      const oldest = index.matches.keys().next().value;
      if (oldest !== undefined) index.matches.delete(oldest);
    }
    const candidates =
      index.results.get(JSON.stringify([originSessionId, toolCallId ?? null])) ?? [];
    // A miss resumes after previously rejected candidates; an accepted first result never changes.
    while (!match.result && match.checked < candidates.length) {
      const candidate = candidates[match.checked];
      if (!candidate) throw new Error("Image result candidate is missing.");
      if (index.ancestry.contains(candidate.id, userId)) match.result = candidate;
      match.checked += 1;
    }
    return match.result;
  }

  /** Skips non-image Entries and stops before this request's first physical User; no message bodies are inspected. */
  private *imageAncestors(entryId: string, firstOrder: number): Generator<{ id: string }> {
    let lineage = this.imageLineages.get(entryId) ?? null;
    while (lineage && lineage.order >= firstOrder) {
      yield lineage;
      lineage = lineage.parent;
    }
  }

  private record(requestId: string): ImageRequestHistoryRecord {
    let record = this.requests.get(requestId);
    if (!record) {
      record = { intents: [], results: [], revision: 0 };
      this.requests.set(requestId, record);
    }
    record.revision += 1;
    return record;
  }

  private add(entry: SessionEntry): void {
    this.entryCount += 1;
    if (entry.type === "custom" && entry.customType === ATTACHMENT_ENTRY_TYPE) {
      for (const attachment of attachmentManifestSchema.parse(entry.data).attachments) {
        const entries = this.attachmentManifests.get(attachment.id) ?? new Set<string>();
        entries.add(entry.id);
        this.attachmentManifests.set(attachment.id, entries);
      }
    }
    const parent = entry.parentId ? sessionEntry(this.manager, entry.parentId) : undefined;
    if (parent?.type === "custom" && parent.customType === IMAGE_REQUEST_INTENT) {
      const children = this.childrenByIntent.get(parent.id) ?? [];
      children.push(entry);
      this.childrenByIntent.set(parent.id, children);
      const { request } = imageIntentSchema.parse(parent.data);
      this.record(request.requestId);
      if (entry.type === "message" && entry.message.role === "user") {
        this.requestByUser.set(entry.id, request.requestId);
        const users = this.usersByRequest.get(request.requestId) ?? new Set<string>();
        users.add(entry.id);
        this.usersByRequest.set(request.requestId, users);
        this.unsettled.add(request.requestId);
      }
    }
    const userId =
      entry.type === "message" && entry.message.role === "user"
        ? this.requestByUser.has(entry.id)
          ? entry.id
          : null
        : entry.parentId
          ? (this.userByEntry.get(entry.parentId) ?? null)
          : null;
    if (userId) this.userByEntry.set(entry.id, userId);
    const requestId = userId ? this.requestByUser.get(userId) : undefined;
    const parentLineage = entry.parentId ? (this.imageLineages.get(entry.parentId) ?? null) : null;
    const lineage =
      userId === entry.id
        ? { id: userId, order: this.entryCount, parent: parentLineage }
        : parentLineage;
    if (lineage) this.imageLineages.set(entry.id, lineage);
    if (requestId && userId && entry.id !== userId) {
      const descendants = this.entriesByUser.get(userId) ?? [];
      descendants.push(entry);
      this.entriesByUser.set(userId, descendants);
      // 普通文本不会改变已完成图片投影；只在图片工具调用出现时失效其缓存。
      if (entry.type === "message" && entry.message.role === "assistant") {
        const calls = entry.message.content.flatMap((block) =>
          block.type === "toolCall" && block.name === IMAGE_GENERATION_TOOL ? [block] : [],
        );
        if (calls.length) {
          this.callsByAssistant.set(entry.id, calls);
          const known = this.callsByUser.get(userId) ?? [];
          known.push(...calls);
          this.callsByUser.set(userId, known);
          this.record(requestId);
        }
      }
    }
    if (entry.type === "custom" && entry.customType === IMAGE_REQUEST_RECEPTION) {
      const reception = imageReceptionSchema.parse(entry.data);
      this.requestsByEntry.set(entry.id, reception.requestId);
      if (reception.toolCallId) {
        this.consumptions.set(
          JSON.stringify([reception.sessionId, reception.requestId]),
          reception,
        );
        this.indexConsumption(entry, reception);
      }
      if (reception.sessionId === this.sessionId) {
        this.receptions.set(reception.requestId, reception);
        if (reception.acceptance === "receiving") this.receiving.add(reception.requestId);
        else this.receiving.delete(reception.requestId);
        this.record(reception.requestId);
      }
    } else if (entry.type === "custom" && entry.customType === IMAGE_REQUEST_INTENT) {
      const intent = imageIntentSchema.parse(entry.data);
      this.requestsByEntry.set(entry.id, intent.request.requestId);
      this.record(intent.request.requestId).intents.push(entry);
    } else if (entry.type === "custom" && entry.customType === IMAGE_REQUEST_ABANDONED) {
      this.abandoned.add(imageAbandonedSchema.parse(entry.data).intentEntryId);
    } else if (entry.type === "custom" && entry.customType === IMAGE_REQUEST_END) {
      const end = imageEndSchema.parse(entry.data);
      this.requestsByEntry.set(entry.id, end.requestId);
      if (!this.endsByUser.has(end.userEntryId)) this.endsByUser.set(end.userEntryId, entry);
      this.record(end.requestId);
    } else if (
      entry.type === "custom" &&
      entry.customType === TOOL_INPUT_ENTRY_TYPE &&
      requestId &&
      userId
    ) {
      const identity = toolEntryIdentitySchema.parse(entry.data);
      // Only image-shaped batch inputs under an image User need this append-time lookup.
      if (imageBatchInputSchema.safeParse(imageCustomToolBody(entry, identity, "input")).success) {
        this.customInputs.set(identity.invocationId, entry);
        const receipt = this.consumption(identity.sessionId, requestId);
        if (receipt?.toolInvocationId === identity.invocationId)
          this.indexCustomInput(entry, receipt);
      }
    } else if (
      entry.type === "custom" &&
      entry.customType === TOOL_RESULT_ENTRY_TYPE &&
      requestId &&
      userId
    ) {
      const identity = toolEntryIdentitySchema.parse(entry.data);
      const receipt = this.consumption(identity.sessionId, requestId);
      if (
        receipt?.toolInvocationId !== identity.invocationId ||
        receipt.toolCallId !== identity.toolCallId ||
        receipt.userEntryId !== userId ||
        identity.runId !== userId
      )
        return;
      const result = imageBatchResultSchema.safeParse(imageCustomResultDetails(entry, identity));
      if (result.success && result.data.originSessionId === identity.sessionId)
        this.record(requestId).results.push(customImageResultRecord(entry, identity));
    } else if (entry.type === "message" && entry.message.role === "toolResult") {
      const resultType = (entry.message.details as { type?: unknown } | undefined)?.type;
      if (resultType === "meerkat.image-result.v1") {
        const current = imageBatchResultSchema.safeParse(entry.message.details);
        if (
          current.success &&
          requestId &&
          this.consumption(current.data.originSessionId, requestId)?.toolCallId ===
            entry.message.toolCallId
        )
          this.record(requestId).results.push(
            imageResultRecord(entry, current.data.originSessionId),
          );
      }
    }
  }

  /** Binds a consumption once to its exact Assistant declaration or fixed input; repeated status facts reuse the binding. */
  private indexConsumption(entry: CustomEntry, receipt: ImageReception): void {
    if (!receipt.toolInvocationId || !receipt.userEntryId || !receipt.toolCallId)
      throw new Error("Image consumption is missing its invocation identity.");
    const input = this.customInputs.get(receipt.toolInvocationId);
    if (input) {
      this.indexCustomInput(input, receipt);
      return;
    }
    if (this.consumedCallsByUser.has(receipt.userEntryId)) return;
    let cursor = entry.parentId;
    while (cursor) {
      const parent = sessionEntry(this.manager, cursor);
      if (!parent) throw new Error("Image consumption ancestor is missing.");
      if (parent.type === "message" && parent.message.role === "assistant") {
        const call = this.callsByAssistant
          .get(parent.id)
          ?.find((candidate) => candidate.id === receipt.toolCallId);
        if (!call || this.userByEntry.get(parent.id) !== receipt.userEntryId)
          throw new Error("Image consumption is missing its exact declaration or Custom input.");
        this.consumedCallsByUser.set(receipt.userEntryId, call);
        return;
      }
      if (parent.type === "message" && parent.message.role === "user") break;
      cursor = parent.parentId;
    }
    throw new Error("Image consumption has no declaring Assistant.");
  }

  /** Binds a consumed batch to its latest fixed Custom input without scanning earlier messages. */
  private indexCustomInput(entry: CustomEntry, receipt: ImageReception): void {
    const identity = toolEntryIdentitySchema.parse(entry.data);
    if (
      identity.sessionId !== receipt.sessionId ||
      identity.runId !== receipt.userEntryId ||
      identity.invocationId !== receipt.toolInvocationId ||
      identity.toolCallId !== receipt.toolCallId ||
      this.userByEntry.get(identity.messageId) !== receipt.userEntryId
    )
      throw new Error("Image consumption does not match its fixed Custom input.");
    const argumentsValue = imageBatchInputSchema.parse(
      imageCustomToolBody(entry, identity, "input"),
    );
    const call = { id: identity.toolCallId, arguments: argumentsValue, identity };
    this.consumedCallsByUser.set(identity.runId, call);
    this.record(receipt.requestId);
  }
}
