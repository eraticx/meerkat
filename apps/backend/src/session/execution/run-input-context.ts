import { AsyncLocalStorage } from "node:async_hooks";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentSession, SessionEntry, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  CONTINUATION_ENTRY_TYPE,
  PLAN_EXECUTION_ENTRY_TYPE,
  type QuotedUserMessage,
  type SessionMessageQueue,
} from "@meerkat/protocol";
import { ApiServiceError } from "../../server/errors.js";
import { RunInputQueue, type RunInputQueueMode } from "./run-input-queue.js";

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

interface QueuedInputMetadata {
  readonly quoted: QuotedUserMessage | undefined;
  readonly discard: () => void;
}

interface InputContext {
  readonly operation?: object;
  readonly attachmentIds: readonly string[];
  readonly queue?: QueuedInputMetadata;
}
export interface ConsumedRunInput {
  readonly mode: "prompt" | RunInputQueueMode;
  readonly attachmentIds: readonly string[];
}

/** Preserves exact input provenance across asynchronous Pi preprocessing and queue consumption. */
export class RunInputContext {
  private readonly context = new AsyncLocalStorage<InputContext>();
  private readonly queued = new WeakMap<object, ConsumedRunInput & { mode: RunInputQueueMode }>();
  private readonly queuedTexts = new WeakMap<object, string>();
  private readonly queuedQuotes = new WeakMap<object, QuotedUserMessage | null>();
  private readonly agents = new WeakMap<Agent, { queue: RunInputQueue; release: () => void }>();
  private readonly releases = new Set<() => void>();

  /** Associates uploads and queued quote metadata with one API invocation across asynchronous input hooks. */
  public withInput<T>(
    attachmentIds: readonly string[],
    action: () => T,
    queue?: QueuedInputMetadata,
  ): T {
    const operation = this.context.getStore()?.operation;
    return this.context.run(
      {
        ...(operation ? { operation } : {}),
        attachmentIds: [...attachmentIds],
        ...(queue ? { queue } : {}),
      },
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

  /** Reads and releases the quote at commit. Null identifies a queued input with no quote. */
  public takeQueuedQuote(message: object): QuotedUserMessage | null | undefined {
    const quoted = this.queuedQuotes.get(message);
    this.queuedQuotes.delete(message);
    return quoted;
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

  /** Reads the live queue bound to this Pi instance, if the runtime is still attached. */
  public queueFor(agent: Agent): RunInputQueue | undefined {
    return this.agents.get(agent)?.queue;
  }

  /** Public Agent queue methods expose the exact message that will later be appended by Pi. */
  public bind(agent: Agent): () => void {
    const existing = this.agents.get(agent);
    if (existing) return existing.release;
    const queue = new RunInputQueue(
      agent,
      (message: AgentMessage, mode) => {
        const { attachmentIds, queue } = this.context.getStore() ?? {};
        if (message.role === "user") {
          const first = Array.isArray(message.content) ? message.content[0] : undefined;
          if (first?.type === "text") this.queuedTexts.set(message, first.text);
          this.queuedQuotes.set(message, queue?.quoted ?? null);
        }
        this.queued.set(message, { mode, attachmentIds: attachmentIds ?? [] });
        return () => {
          this.queued.delete(message);
          this.queuedTexts.delete(message);
          this.queuedQuotes.delete(message);
          queue?.discard();
        };
      },
      (message) => this.queued.get(message)?.mode,
    );
    const release = () => {
      queue.dispose();
      this.agents.delete(agent);
      this.releases.delete(release);
    };
    this.agents.set(agent, { queue, release });
    this.releases.add(release);
    return release;
  }

  /** Publishes the live queue until the returned cleanup detaches its Agent. */
  public observeQueue(
    session: AgentSession,
    publish: (readQueue: () => SessionMessageQueue) => void,
  ): () => void {
    const release = this.bind(session.agent);
    const queue = this.queueFor(session.agent);
    if (!queue) throw new Error("Session input queue is not bound.");
    queue.observe(session, () => publish(() => queue.snapshot()));
    return release;
  }

  /** Releases Agent decorators when startup fails or the Host has fully stopped. */
  public dispose(): void {
    for (const release of this.releases) release();
  }
}
