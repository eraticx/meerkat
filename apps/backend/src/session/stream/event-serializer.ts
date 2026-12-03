import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

import { piAgentSessionEventSchema, type PiAgentSessionEvent } from "@meerkat/protocol";

/** Serializes Pi events with an empty assistant start snapshot; rejects invalid public fields. */
export function serializePiSessionEvent(event: AgentSessionEvent): PiAgentSessionEvent {
  return piAgentSessionEventSchema.parse(toJsonSafe(projectPiEvent(event)));
}

function projectPiEvent(event: AgentSessionEvent): unknown {
  if (event.type === "message_start" && event.message.role === "assistant") {
    // Pi shares mutable content across queued events; subsequent deltas supply the content.
    return { ...event, message: { ...event.message, content: [] } };
  }
  return event;
}

/** Converts provider/tool detail values to the JSON subset accepted by Protocol. */
export function toJsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
