import type { AgentSession } from "@earendil-works/pi-coding-agent";

import {
  piAssistantMessageSchema,
  type SessionUiRequest,
  type Session,
  type SessionHistory,
} from "@meerkat/protocol";

import { toJsonSafe } from "../stream/event-serializer.js";
import { getTitleGenerationError } from "./title-state.js";
import { collectCacheHitPercentage } from "../telemetry/cache-usage.js";
import { getSessionProjection } from "../history/projection-index.js";
import { sessionBranch } from "../history/session-history.js";

/** Captures product state; HTTP may include the current Assistant, while durable streams use draft offsets. */
export function createSessionSnapshot(
  session: AgentSession,
  metadata: Session,
  pendingUiRequest: SessionUiRequest | null,
  history: SessionHistory,
  includeStreaming = true,
) {
  return {
    ...createSessionState(session, metadata, pendingUiRequest, includeStreaming),
    entries: history.entries,
    ...(history.entryReferences
      ? { entryReferences: history.entryReferences, entryOrder: history.entryOrder }
      : {}),
    historyCursor: history.nextCursor,
    leadingContinuation: history.leadingContinuation,
  };
}

/** Captures runtime/control state without cloning or validating the entire Entry tree. */
export function createSessionState(
  session: AgentSession,
  metadata: Session,
  pendingUiRequest: SessionUiRequest | null,
  includeStreaming = false,
) {
  const streaming = session.state.streamingMessage;
  const projection = getSessionProjection(session.sessionManager);
  return {
    session: metadata,
    leafId: session.sessionManager.getLeafId(),
    isStreaming: session.isStreaming,
    isCompacting: session.isCompacting,
    streamingMessage:
      includeStreaming && streaming?.role === "assistant"
        ? piAssistantMessageSchema.parse(toJsonSafe(streaming))
        : null,
    steering: [...session.getSteeringMessages()],
    followUp: [...session.getFollowUpMessages()],
    pendingToolCallIds: [...session.state.pendingToolCalls],
    pendingUiRequest,
    titleGenerationError: getTitleGenerationError(session),
    mode: metadata.mode,
    cacheHitPercentage: projection
      ? projection.state().cacheHitPercentage
      : collectCacheHitPercentage([...sessionBranch(session.sessionManager)]),
  };
}
