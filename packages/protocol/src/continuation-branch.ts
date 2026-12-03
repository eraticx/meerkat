import {
  CONTINUATION_ENTRY_TYPE,
  RESPONSE_STOP_ENTRY_TYPE,
  continuationDetailsSchema,
  responseStopDataSchema,
  type ContinuationDetails,
  type LeadingContinuation,
} from "./continuation.js";

/** 仅依赖 Pi 可序列化结构；不包含运行时、工具执行或生命周期逻辑。 */
export interface ContinuationBranchEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly customType?: string;
  readonly display?: boolean;
  readonly details?: unknown;
  readonly data?: unknown;
  readonly message?: {
    readonly role: string;
    readonly content?: unknown;
    readonly stopReason?: string;
    readonly toolCallId?: string;
    readonly toolName?: string;
  };
}

/** 当前可请求目标；工具结果可能仍需 Backend 在互斥范围内补齐。 */
export interface ContinuationCandidate {
  readonly entryId: string;
  readonly details: ContinuationDetails;
}

/** 空白文本不算 partial；Thinking 可重推理，结构化调用不代表已经执行。 */
export function hasContinuationPartial(message: { readonly content?: unknown }): boolean {
  return (
    Array.isArray(message.content) &&
    message.content.some((block: unknown) => {
      if (!block || typeof block !== "object") return false;
      if ("type" in block && block.type === "text")
        return "text" in block && typeof block.text === "string" && Boolean(block.text.trim());
      if ("type" in block && block.type === "thinking")
        return (
          "thinking" in block &&
          typeof block.thinking === "string" &&
          Boolean(block.thinking.trim())
        );
      return isStructuredCall(block);
    })
  );
}

function isStructuredCall(
  block: unknown,
): block is { type: "toolCall"; id: string; name: string; arguments: object } {
  return Boolean(
    block &&
    typeof block === "object" &&
    "type" in block &&
    block.type === "toolCall" &&
    "id" in block &&
    typeof block.id === "string" &&
    block.id.length &&
    "name" in block &&
    typeof block.name === "string" &&
    block.name.length &&
    "arguments" in block &&
    block.arguments &&
    typeof block.arguments === "object" &&
    !Array.isArray(block.arguments),
  );
}

/**
 * 顺序验证祖先路径、续写链及停止关联。分页边界只辅助分组，不能证明续写资格。
 * 返回的 candidate 仅是结构资格，Backend 还需验证 idle、有效上下文及工具对账。
 */
export function analyzeContinuationBranch(
  branch: readonly ContinuationBranchEntry[],
  leading: LeadingContinuation | null = null,
) {
  const analysis = new ContinuationBranchAnalyzer(leading);
  for (const entry of branch) analysis.append(entry);
  return analysis.result();
}

/**
 * 增量验证单条祖先路径；仅保留身份和分组事实，不复制消息正文。
 * 导航至非后继路径时须创建新实例；result 中的集合由分析器持有，调用者不得修改。
 */
export class ContinuationBranchAnalyzer {
  private readonly markers = new Map<string, ContinuationDetails>();
  private readonly groups = new Map<string, LeadingContinuation>();
  private readonly stopped = new Set<string>();
  private readonly positions = new Map<string, number>();
  private readonly ids: string[] = [];
  private candidate: ContinuationCandidate | null = null;
  private calls: { id: string; name: string }[] = [];
  private resultCount = 0;
  private previous: string | null | undefined;
  private historyComplete = true;
  private invalid = false;

  public constructor(private group: LeadingContinuation | null = null) {}

  /** 追加一个相邻节点；断链或重复身份后锁定无效状态，不恢复续写资格。 */
  public append(entry: ContinuationBranchEntry): void {
    if (this.invalid) return;
    if (this.previous === undefined) {
      this.previous = entry.parentId;
      this.historyComplete = entry.parentId === null;
    }
    if (this.positions.has(entry.id) || entry.parentId !== this.previous) {
      this.invalid = true;
      return;
    }
    this.previous = entry.id;
    if (entry.type === "custom" && entry.customType === RESPONSE_STOP_ENTRY_TYPE) {
      const stop = responseStopDataSchema.safeParse(entry.data);
      if (stop.success && this.positions.has(stop.data.targetEntryId)) {
        this.stopped.add(stop.data.targetEntryId);
        if (
          this.candidate &&
          [
            this.candidate.entryId,
            this.candidate.details.targetEntryId,
            this.candidate.details.rootEntryId,
          ].includes(stop.data.targetEntryId)
        )
          this.candidate = null;
      } else this.candidate = null;
    } else if (entry.type === "custom_message" && entry.customType === CONTINUATION_ENTRY_TYPE) {
      const parsed = continuationDetailsSchema.safeParse(entry.details);
      const details = parsed.success ? parsed.data : null;
      // Pi 不执行失败回复中的流式调用，续写标记无需等待这些调用产生结果。
      const valid =
        details &&
        entry.display === false &&
        this.candidate &&
        details.targetEntryId === this.candidate.details.targetEntryId &&
        details.rootEntryId === this.candidate.details.rootEntryId &&
        details.recoveryOfEntryId === this.candidate.details.recoveryOfEntryId;
      if (valid && details) {
        this.markers.set(entry.id, details);
        this.group = { rootEntryId: details.rootEntryId, markerEntryId: entry.id };
        const start = this.positions.get(details.targetEntryId);
        if (start !== undefined) {
          for (let index = start; index < this.ids.length; index += 1) {
            const id = this.ids[index];
            if (id !== undefined) this.groups.set(id, this.group);
          }
        }
        this.candidate = {
          entryId: entry.id,
          details: { ...details, recoveryOfEntryId: entry.id },
        };
      } else {
        this.candidate = null;
        // A page boundary proves display membership even when references are not loaded yet.
        if (!(details && this.group?.rootEntryId === details.rootEntryId && !this.historyComplete))
          this.group = null;
      }
    } else if (entry.type === "message" && entry.message?.role === "assistant") {
      const message = entry.message;
      this.calls = Array.isArray(message.content)
        ? message.content.filter(isStructuredCall).map(({ id, name }) => ({ id, name }))
        : [];
      this.resultCount = 0;
      this.candidate =
        message.stopReason === "error" && !this.stopped.has(this.group?.rootEntryId ?? entry.id)
          ? {
              entryId: entry.id,
              details: {
                version: 1,
                targetEntryId: entry.id,
                rootEntryId: this.group?.rootEntryId ?? entry.id,
              },
            }
          : null;
    } else if (entry.type === "message" && entry.message?.role === "toolResult") {
      const call = this.calls[this.resultCount];
      if (!call || call.id !== entry.message.toolCallId || call.name !== entry.message.toolName) {
        this.candidate = null;
        // Results at the beginning of a partial page can still belong to its proven group.
        if (this.historyComplete) this.group = null;
      } else this.resultCount += 1;
      if (this.candidate?.details.recoveryOfEntryId) this.candidate = null;
    } else if (
      entry.type === "message" ||
      entry.type === "custom_message" ||
      entry.type === "compaction" ||
      entry.type === "branch_summary"
    ) {
      this.candidate = null;
      this.group = null;
      this.calls = [];
      this.resultCount = 0;
      this.historyComplete = true;
    }
    if (this.group) this.groups.set(entry.id, this.group);
    this.positions.set(entry.id, this.ids.length);
    this.ids.push(entry.id);
  }

  /** 返回当前分组和结构资格；Backend 仍需复核有效上下文及互斥执行边界。 */
  public result() {
    return {
      candidate: this.historyComplete && !this.invalid ? this.candidate : null,
      markers: this.markers as ReadonlyMap<string, ContinuationDetails>,
      groups: this.groups as ReadonlyMap<string, LeadingContinuation>,
      stopped: this.stopped as ReadonlySet<string>,
      activeGroup: this.invalid ? null : this.group,
    };
  }
}
