import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  PLAN_DOCUMENT_ENTRY_TYPE,
  PLAN_EXECUTION_ENTRY_TYPE,
  PLAN_MODE_ENTRY_TYPE,
  PLAN_SELECTION_ENTRY_TYPE,
  piThinkingLevelSchema,
  planDocumentEntrySchema,
  planExecutionDetailsSchema,
  planModeEntryDataSchema,
  planSelectionEntrySchema,
  sessionModelSchema,
  type PiThinkingLevel,
  type PlanExecutionDetails,
  type SessionModel,
  type SessionMode,
  type SessionPlan,
} from "@meerkat/protocol";
import { SessionContinuationIndex } from "./continuation-index.js";
import { runtimeEntries, sessionEntries, sessionBranch, sessionEntry } from "./session-history.js";

const indexes = new WeakMap<SessionManager, SessionProjectionIndex>();

interface BranchState {
  model: SessionModel | null;
  thinkingLevel: PiThinkingLevel;
  mode: SessionMode;
  currentPlanId: string | null;
  warmedUp: boolean;
  totalInput: number;
  totalCacheRead: number;
}

/** Registers one Host-owned index before append decorators; provisional captures are never public facts. */
export function bindSessionProjection(manager: SessionManager): {
  appended: (entry: SessionEntry) => void;
  dispose: () => void;
} {
  if (indexes.has(manager)) throw new Error("Session projection is already bound.");
  const index = new SessionProjectionIndex(manager);
  indexes.set(manager, index);
  return {
    appended: (entry) => index.appended(entry),
    dispose: () => indexes.delete(manager),
  };
}

/** Unbound managers are confined to explicit creation and fork preparation. */
export function getSessionProjection(manager: SessionManager): SessionProjectionIndex | undefined {
  return indexes.get(manager);
}

/** Keeps only product projections; native bodies remain owned by Pi and authoritative SQLite records. */
class SessionProjectionIndex {
  private readonly sessionId: string;
  private entryCount = 0;
  private leaf: string | null = null;
  private branch = emptyBranch();
  private continuation = new SessionContinuationIndex();
  private readonly executions = new Map<string, PlanExecutionDetails>();
  private planExecutions: PlanExecutionDetails[] = [];
  private readonly documents = new Map<string, SessionPlan>();
  private plans: SessionPlan[] = [];
  private firstUser: { id: string } | null = null;
  private userCount = 0;
  public title: string | null = null;
  public updatedAt: string;

  public constructor(private readonly manager: SessionManager) {
    this.sessionId = manager.getSessionId();
    const header = manager.getHeader();
    if (!header) throw new Error("Session projection requires a native header.");
    this.updatedAt = header.timestamp;
    // A single full read at Host loading; subsequent appends arrive through the installed observer.
    for (const entry of sessionEntries(manager)) this.appended(entry);
  }

  /** Rebuilds after an exclusive history replacement; no body from the deleted turn survives. */
  public reset(): void {
    this.entryCount = 0;
    this.leaf = null;
    this.branch = emptyBranch();
    this.continuation = new SessionContinuationIndex();
    this.executions.clear();
    this.planExecutions = [];
    this.documents.clear();
    this.plans = [];
    this.firstUser = null;
    this.userCount = 0;
    this.title = null;
    const header = this.manager.getHeader();
    if (!header) throw new Error("Session projection requires a native header.");
    this.updatedAt = header.timestamp;
    for (const entry of sessionEntries(this.manager)) this.appended(entry);
  }

  /** Applies one captured append in physical order; a failed commit invalidates the entire Host. */
  public appended(entry: SessionEntry): void {
    if (
      this.manager.getSessionId() !== this.sessionId ||
      this.entryCount >= this.manager.getEntryCount()
    )
      throw new Error("Session projection received an invalid append boundary.");
    this.entryCount += 1;
    this.updatedAt = entry.timestamp;
    if (entry.type === "message" && entry.message.role === "user") {
      this.firstUser ??= { id: entry.id };
      this.userCount += 1;
    }
    if (entry.type === "session_info") this.title = entry.name?.trim() || null;
    if (entry.type === "custom" && entry.customType === PLAN_DOCUMENT_ENTRY_TYPE) {
      const parsed = planDocumentEntrySchema.safeParse(entry.data);
      if (parsed.success) {
        this.documents.set(parsed.data.plan.id, parsed.data.plan);
        this.plans = [...this.documents.values()];
      }
    }
  }

  /** Physical User inputs across all branches, matching title-generation semantics without rescanning. */
  public userInputs() {
    this.assertCurrent();
    const first = this.firstUser ? sessionEntry(this.manager, this.firstUser.id) : undefined;
    return {
      count: this.userCount,
      first: first?.type === "message" && first.message.role === "user" ? first : null,
    };
  }

  /** Reads the current branch, reducing only new descendants; non-linear navigation rebuilds that path. */
  public state() {
    this.assertCurrent();
    const leaf = this.manager.getLeafId();
    if (leaf !== this.leaf) {
      const path: SessionEntry[] = [];
      const resident = new Map(runtimeEntries(this.manager).map((entry) => [entry.id, entry]));
      let cursor = leaf;
      while (cursor !== null && cursor !== this.leaf) {
        const entry = resident.get(cursor);
        if (!entry) break;
        path.push(entry);
        cursor = entry.parentId;
      }
      if (cursor === this.leaf && this.leaf !== null) {
        for (const entry of path.reverse()) this.reduce(entry);
      } else {
        this.branch = emptyBranch();
        this.continuation = new SessionContinuationIndex();
        this.executions.clear();
        this.planExecutions = [];
        for (const entry of sessionBranch(this.manager)) this.reduce(entry);
      }
      this.leaf = leaf;
    }
    const { totalInput, totalCacheRead } = this.branch;
    return {
      model: this.branch.model,
      thinkingLevel: this.branch.thinkingLevel,
      mode: this.branch.mode,
      currentPlanId: this.branch.currentPlanId,
      plans: this.plans,
      planExecutions: this.planExecutions,
      cacheHitPercentage:
        totalInput > 0 ? Math.min(100, Math.round((totalCacheRead / totalInput) * 100)) : null,
    };
  }

  /** Reuses append-reduced continuation facts, rebuilding only after navigation to another path. */
  public continuationState(): SessionContinuationIndex {
    this.state();
    return this.continuation;
  }

  private assertCurrent(): void {
    if (
      this.manager.getSessionId() !== this.sessionId ||
      this.manager.getEntryCount() !== this.entryCount
    )
      throw new Error("Session projection missed a captured append; reload the Host.");
  }

  private reduce(entry: SessionEntry): void {
    this.continuation.append(entry);
    if (entry.type === "model_change") {
      const model = sessionModelSchema.safeParse({
        provider: entry.provider,
        modelId: entry.modelId,
      });
      this.branch.model = model.success ? model.data : null;
    } else if (entry.type === "thinking_level_change") {
      this.branch.thinkingLevel = piThinkingLevelSchema.parse(entry.thinkingLevel);
    } else if (entry.type === "custom" && entry.customType === PLAN_MODE_ENTRY_TYPE) {
      const mode = planModeEntryDataSchema.safeParse(entry.data);
      if (mode.success) this.branch.mode = mode.data.mode;
    } else if (entry.type === "custom" && entry.customType === PLAN_SELECTION_ENTRY_TYPE) {
      const selection = planSelectionEntrySchema.safeParse(entry.data);
      if (selection.success) this.branch.currentPlanId = selection.data.planId;
    } else if (entry.type === "custom_message" && entry.customType === PLAN_EXECUTION_ENTRY_TYPE) {
      this.branch.mode = "normal";
      if (!entry.display) {
        const value = planExecutionDetailsSchema.parse(entry.details);
        this.executions.set(`${value.planId}:${value.revision}`, value);
        this.planExecutions = [...this.executions.values()];
      }
    } else if (
      entry.type === "message" &&
      entry.message.role === "assistant" &&
      ["stop", "length", "toolUse"].includes(entry.message.stopReason)
    ) {
      const usage = entry.message.usage;
      const input = usage.input + usage.cacheRead + usage.cacheWrite;
      if (input <= 0) return;
      if (!this.branch.warmedUp) this.branch.warmedUp = true;
      else {
        this.branch.totalInput += input;
        this.branch.totalCacheRead += usage.cacheRead;
      }
    }
  }
}

function emptyBranch(): BranchState {
  return {
    model: null,
    thinkingLevel: "off",
    mode: "normal",
    currentPlanId: null,
    warmedUp: false,
    totalInput: 0,
    totalCacheRead: 0,
  };
}
