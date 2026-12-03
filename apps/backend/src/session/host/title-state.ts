import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { getSessionProjection } from "../history/projection-index.js";

const generationErrors = new WeakMap<SessionManager, string>();

/** Returns the current automatic-title failure associated with a live Session manager. */
export function getTitleGenerationError(session: AgentSession): string | null {
  return generationErrors.get(session.sessionManager) ?? null;
}

/** Clears the current automatic-title failure associated with a live Session manager. */
export function clearTitleGenerationError(session: AgentSession): void {
  generationErrors.delete(session.sessionManager);
}

/**
 * Writes a Session title and its recoverable generation failure as one observable state change.
 *
 * @param session - Live Pi Session receiving the title.
 * @param name - Generated, fallback, or user-authored title.
 * @param error - User-safe automatic generation failure; null clears an earlier failure.
 * @param expectedName - When supplied, the write occurs only if the current title still matches.
 * @returns Whether the title was written.
 */
export function setSessionTitle(
  session: AgentSession,
  name: string,
  error: string | null,
  expectedName?: string | null,
): boolean {
  const currentName =
    getSessionProjection(session.sessionManager)?.title ?? session.sessionName ?? null;
  if (expectedName !== undefined && currentName !== expectedName) return false;
  if (error) generationErrors.set(session.sessionManager, error);
  else generationErrors.delete(session.sessionManager);
  session.setSessionName(name);
  return true;
}
