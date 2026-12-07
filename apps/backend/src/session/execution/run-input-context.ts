import { AsyncLocalStorage } from "node:async_hooks";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import { CONTINUATION_ENTRY_TYPE, PLAN_EXECUTION_ENTRY_TYPE } from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";

const MAX_PENDING_ENTRIES = 256;
const MAX_PENDING_BYTES = 16 * 1024 * 1024;

/** Throws STORAGE_BACKPRESSURE before staged input Entries exceed the write budget. */
export function checkPendingEntryBudget(entries: readonly SessionEntry[]): void {
  if (
    entries.length > MAX_PENDING_ENTRIES ||
    entries.reduce((size, entry) => size + Buffer.byteLength(JSON.stringify(entry)) * 3, 0) >
      MAX_PENDING_BYTES
  )
    throw new ApiServiceError("STORAGE_BACKPRESSURE", "待提交原生消息超出会话写入预算。");
}

/** Only captured User, continuation and plan-execution inputs may begin or reopen an accepted Run. */
export function isRunInput(entry: SessionEntry): boolean {
  return (
    (entry.type === "message" && entry.message.role === "user") ||
    (entry.type === "custom_message" &&
      [CONTINUATION_ENTRY_TYPE, PLAN_EXECUTION_ENTRY_TYPE].includes(entry.customType))
  );
}

interface InputContext {
  readonly operation?: object;
  readonly attachmentIds: readonly string[];
}
export interface ConsumedRunInput {
  readonly mode: "prompt" | "steer" | "follow-up";
  readonly attachmentIds: readonly string[];
}

/** Preserves exact input provenance across asynchronous Pi preprocessing and queue consumption. */
export class RunInputContext {
  private readonly context = new AsyncLocalStorage<InputContext>();
  private readonly queued = new WeakMap<object, ConsumedRunInput>();
  private readonly queuedTexts = new WeakMap<object, string>();
  private readonly agents = new WeakMap<Agent, () => void>();
  private readonly releases = new Set<() => void>();

  /** Associates uploads with one API invocation, including asynchronous input hooks. */
  public withInput<T>(attachmentIds: readonly string[], action: () => T): T {
    return this.context.run(
      { ...this.context.getStore(), attachmentIds: [...attachmentIds] },
      action,
    );
  }

  /** 读取追加前的输入附件身份，排队消息优先于当前异步上下文，保留重复上传的显示名称。 */
  public attachmentsFor(message: object): readonly string[] {
    return this.queued.get(message)?.attachmentIds ?? this.context.getStore()?.attachmentIds ?? [];
  }

  /** Returns the exact queued message's text before Pi normalizes images, or undefined if unrecorded. */
  public queuedTextFor(message: object): string | undefined {
    return this.queuedTexts.get(message);
  }

  /** Carries the owning Host operation through models, tools and late asynchronous callbacks. */
  public withOperation<T>(operation: object, action: () => T): T {
    return this.context.run({ attachmentIds: [], ...this.context.getStore(), operation }, action);
  }

  public get operation(): object | undefined {
    return this.context.getStore()?.operation;
  }

  /** Identifies a captured User by its original Pi object, never by text, images or timestamp. */
  public consume(manager: SessionManager, entry: SessionEntry, initial: boolean): ConsumedRunInput {
    const live = manager.getEntry(entry.id);
    const message = live?.type === "message" ? live.message : undefined;
    const queued = message ? this.queued.get(message) : undefined;
    if (message) {
      this.queued.delete(message);
      this.queuedTexts.delete(message);
    }
    return (
      queued ?? {
        mode: "prompt",
        attachmentIds: initial ? (this.context.getStore()?.attachmentIds ?? []) : [],
      }
    );
  }

  /** Public Agent queue methods expose the exact message that will later be appended by Pi. */
  public bind(agent: Agent): () => void {
    const existing = this.agents.get(agent);
    if (existing) return existing;
    const steer = agent.steer;
    const followUp = agent.followUp;
    const mode = agent.followUpMode;
    const remember = (message: AgentMessage, kind: ConsumedRunInput["mode"]) => {
      if (message.role === "user" && Array.isArray(message.content)) {
        const first = message.content[0];
        if (first?.type === "text") this.queuedTexts.set(message, first.text);
      }
      this.queued.set(message, {
        mode: kind,
        attachmentIds: this.context.getStore()?.attachmentIds ?? [],
      });
    };
    agent.steer = (message) => {
      remember(message, "steer");
      steer.call(agent, message);
    };
    agent.followUp = (message) => {
      remember(message, "follow-up");
      followUp.call(agent, message);
    };
    // Several questions cannot share one provider request while each claims its own answer Run.
    agent.followUpMode = "one-at-a-time";
    const release = () => {
      agent.steer = steer;
      agent.followUp = followUp;
      agent.followUpMode = mode;
      this.agents.delete(agent);
      this.releases.delete(release);
    };
    this.agents.set(agent, release);
    this.releases.add(release);
    return release;
  }

  /** Releases Agent decorators when startup fails or the Host has fully stopped. */
  public dispose(): void {
    for (const release of this.releases) release();
  }
}
