import { attachmentIdFromText } from "@meerkat/protocol";

import type { SessionRegistry } from "../registry.js";
import type { SessionRepository } from "../repository.js";
import type { SessionHost } from "./host.js";
import type { SessionModelRuntime } from "./model-runtime.js";
import {
  generateSessionTitle,
  isMetaNarrativeTitle,
  titleGenerationError,
} from "./title-generator.js";

/**
 * Coordinates automatic Session title generation and background recovery for untitled Sessions.
 */
export class SessionTitleRecovery {
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly attempted = new Set<string>();

  public constructor(
    private readonly repository: SessionRepository,
    private readonly registry: SessionRegistry,
    private readonly models: SessionModelRuntime,
  ) {}

  /**
   * Resets recovery tracking before an existing turn is replaced on the active branch.
   *
   * @param sessionId - Session whose latest user message is being replaced.
   */
  public resetAttempt(sessionId: string): void {
    this.attempted.delete(sessionId);
  }

  /**
   * Schedules automatic title generation after a prompt or replaced message is accepted.
   *
   * @param host - Loaded Session Host that accepted the user input.
   * @param fallbackMessage - Raw text submitted by the caller when first-entry extraction is empty.
   */
  public scheduleForAcceptedPrompt(host: SessionHost, fallbackMessage: string): void {
    const current = host.describe();
    if (current.name !== null || current.model === null) return;
    const first = extractFirstUserMessage(host);
    const sourceText = (
      host.projection.userInputs().count === 1 ? fallbackMessage : first?.text || fallbackMessage
    ).trim();
    if (!sourceText) return;
    const sessionId = current.sessionId;
    const firstUserId = first?.id ?? null;
    const job = generateSessionTitle(this.models, current.model, sourceText)
      .then((result) => {
        if (
          this.registry.peek(sessionId) !== host ||
          (firstUserId !== null && host.projection.userInputs().first?.id !== firstUserId)
        ) {
          return;
        }
        if (host.setTitle(result.title, titleGenerationError(result))) {
          this.attempted.add(sessionId);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.jobs.get(sessionId) === job) {
          this.jobs.delete(sessionId);
        }
      });
    this.jobs.set(sessionId, job);
  }

  /**
   * Triggers background title recovery when a client opens a stream for an untitled Session with Runs.
   *
   * @param sessionId - Session being subscribed to on the runtime event stream.
   */
  public recoverOnStream(sessionId: string): void {
    const existing = this.registry.peek(sessionId);
    if (existing && !existing.isInvalid) {
      this.scheduleMissingRecovery(existing);
      return;
    }
    if (this.jobs.has(sessionId) || this.attempted.has(sessionId)) return;
    const metadata = this.repository.getSession(sessionId);
    if (!metadata || metadata.model === null || !needsTitleRecovery(metadata.title)) return;
    if (this.repository.runtime.queries.listRuns(sessionId, undefined, 1).runs.length === 0) return;
    void this.registry
      .withHost(sessionId, async (host) => {
        this.scheduleMissingRecovery(host);
      })
      .catch(() => undefined);
  }

  /**
   * Regenerates a missing, fallback-command, or narrated title without blocking Session reads.
   *
   * @param host - Loaded Session Host to inspect and update.
   */
  public scheduleMissingRecovery(host: SessionHost): void {
    const session = host.describe();
    const titleToReplace = session.name;
    if (
      !needsTitleRecovery(titleToReplace) ||
      session.model === null ||
      this.jobs.has(session.sessionId) ||
      this.attempted.has(session.sessionId)
    ) {
      return;
    }
    const firstUser = extractFirstUserMessage(host);
    if (!firstUser) return;

    const job = generateSessionTitle(this.models, session.model, firstUser.text)
      .then((result) => {
        if (
          this.registry.peek(session.sessionId) !== host ||
          host.projection.userInputs().first?.id !== firstUser.id
        ) {
          return;
        }
        if (host.setTitle(result.title, titleGenerationError(result), titleToReplace)) {
          this.attempted.add(session.sessionId);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.jobs.get(session.sessionId) === job) {
          this.jobs.delete(session.sessionId);
        }
      });
    this.jobs.set(session.sessionId, job);
  }
}

function needsTitleRecovery(title: string | null): boolean {
  return title === null || isMetaNarrativeTitle(title) || /^\/(?:mcp|skill):/u.test(title);
}

function extractFirstUserMessage(host: SessionHost): { id: string; text: string } | null {
  const firstUserEntry = host.projection.userInputs().first;
  if (
    !firstUserEntry ||
    firstUserEntry.type !== "message" ||
    firstUserEntry.message.role !== "user"
  ) {
    return null;
  }
  const content = firstUserEntry.message.content;
  const text = (
    typeof content === "string"
      ? content
      : content
          .map((block) =>
            block.type === "text" && !attachmentIdFromText(block.text) ? block.text : "",
          )
          .join("\n")
  ).trim();
  return text ? { id: firstUserEntry.id, text } : null;
}
