import { randomUUID } from "node:crypto";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import {
  toCompactUuid,
  type QueuedSessionMessage,
  type SessionMessageQueue,
} from "@meerkat/protocol";
import { SessionBusyError } from "../errors.js";

export type RunInputQueueMode = "steer" | "follow-up";

interface QueuedInput {
  readonly item: QueuedSessionMessage;
  readonly mode: RunInputQueueMode;
  readonly discard: () => void;
}

/** Projects live Pi inputs by identity and removes a single input through public Agent queue methods. */
export class RunInputQueue {
  private readonly pending = new Map<AgentMessage, QueuedInput>();
  private readonly enqueue: Record<RunInputQueueMode, (message: AgentMessage) => void>;
  private readonly clear: Record<RunInputQueueMode, () => void>;
  private changed: (() => void) | undefined;
  private piDisplayDirty = false;
  public readonly dispose: () => void;

  public constructor(
    private readonly agent: Agent,
    remember: (message: AgentMessage, mode: RunInputQueueMode) => () => void,
    private readonly modeFor: (message: AgentMessage) => RunInputQueueMode | undefined,
  ) {
    const { steer, followUp, clearSteeringQueue, clearFollowUpQueue } = agent;
    const followUpMode = agent.followUpMode;
    this.enqueue = { steer: steer.bind(agent), "follow-up": followUp.bind(agent) };
    this.clear = {
      steer: clearSteeringQueue.bind(agent),
      "follow-up": clearFollowUpQueue.bind(agent),
    };
    const enqueue = (message: AgentMessage, mode: RunInputQueueMode) => {
      const discard = remember(message, mode);
      this.enqueue[mode](message);
      if (message.role !== "user") return;
      const content = message.content;
      const first = Array.isArray(content) ? content[0] : undefined;
      const rawText =
        typeof content === "string" ? content : first?.type === "text" ? first.text : "";
      const imageCount = Array.isArray(content)
        ? content.filter((block) => block.type === "image").length
        : 0;
      const text =
        rawText.trim().length > 0
          ? rawText
          : imageCount > 1
            ? `[${imageCount} 张图片]`
            : imageCount === 1
              ? "[图片]"
              : rawText;
      this.pending.set(message, { item: { id: toCompactUuid(randomUUID()), text }, mode, discard });
      this.changed?.();
    };
    const clear = (mode: RunInputQueueMode) => {
      this.clear[mode]();
      let changed = false;
      for (const [message, input] of this.pending) {
        if (input.mode !== mode) continue;
        this.pending.delete(message);
        changed = true;
      }
      if (changed) this.changed?.();
    };
    agent.steer = (message) => enqueue(message, "steer");
    agent.followUp = (message) => enqueue(message, "follow-up");
    agent.clearSteeringQueue = () => clear("steer");
    agent.clearFollowUpQueue = () => clear("follow-up");
    // Separate follow-up inputs start separate Runs.
    agent.followUpMode = "one-at-a-time";
    const unsubscribe = agent.subscribe((event) => {
      const started = event.type === "message_start" && this.pending.delete(event.message);
      const empty = !agent.hasQueuedMessages();
      // A failed turn can finish after polling the queue, before message_start.
      if (event.type === "agent_end" && empty && this.pending.size > 0) this.piDisplayDirty = true;
      if (started || (this.piDisplayDirty && empty)) this.changed?.();
    });
    this.dispose = () => {
      unsubscribe();
      this.changed = undefined;
      this.pending.clear();
      agent.steer = steer;
      agent.followUp = followUp;
      agent.clearSteeringQueue = clearSteeringQueue;
      agent.clearFollowUpQueue = clearFollowUpQueue;
      agent.followUpMode = followUpMode;
    };
  }

  /** Returns the two queues in enqueue order. */
  public snapshot(): SessionMessageQueue {
    const snapshot: SessionMessageQueue = { steering: [], followUp: [] };
    for (const { item, mode } of this.pending.values()) {
      (mode === "steer" ? snapshot.steering : snapshot.followUp).push(item);
    }
    return snapshot;
  }

  /** Publishes queue changes and clears Pi's text previews after its real queues have emptied. */
  public observe(session: AgentSession, publish: () => void): void {
    this.changed = () => {
      if (this.piDisplayDirty && !this.agent.hasQueuedMessages()) {
        this.piDisplayDirty = false;
        session.clearQueue();
      }
      publish();
    };
  }

  /** Cancels only an input still waiting in Pi. A stale ID or already selected input is a no-op. */
  public cancel(messageId: string): void {
    for (const [message, input] of this.pending) {
      if (input.item.id !== messageId) continue;
      if (this.removeFromAgent(message, input.mode)) {
        input.discard();
        this.piDisplayDirty = true;
      }
      this.pending.delete(message);
      this.changed?.();
      return;
    }
  }

  private removeFromAgent(message: AgentMessage, mode: RunInputQueueMode): boolean {
    const { agent } = this;
    const { steeringMode, followUpMode } = agent;
    try {
      agent.steeringMode = "all";
      agent.followUpMode = "all";
      const firstQueue = agent.peekQueuedMessages();
      const head = firstQueue[0];
      if (!head) return false;
      const firstMode = this.modeFor(head);
      if (!firstMode) throw new SessionBusyError();
      if (mode === firstMode) return this.removeItemIn(mode, firstQueue, message);
      if (mode === "steer") return false;

      // Pi peeks at the steering queue first. Expose the follow-up queue synchronously,
      // then restore the original steering objects before the Agent loop can poll again.
      this.clear.steer();
      try {
        return this.removeItemIn(mode, agent.peekQueuedMessages(), message);
      } finally {
        for (const queued of firstQueue) this.enqueue.steer(queued);
      }
    } finally {
      agent.steeringMode = steeringMode;
      agent.followUpMode = followUpMode;
    }
  }

  private removeItemIn(
    mode: RunInputQueueMode,
    queue: AgentMessage[],
    target: AgentMessage,
  ): boolean {
    if (!queue.includes(target)) return false;
    this.clear[mode]();
    for (const message of queue) {
      if (message !== target) this.enqueue[mode](message);
    }
    return true;
  }
}
