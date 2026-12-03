import type { RunSummary, SessionSnapshot } from "@meerkat/protocol";
import { toSession } from "../list-service.js";
import { SessionNotFoundError } from "../errors.js";
import type { SessionRepository } from "../repository.js";
import {
  readPlanBranchScope,
  readStoredSessionCurrentPlanId,
} from "../planning/plan-projection.js";
import { readSessionPlanPage } from "../planning/plan-page.js";
import type { AttachmentService } from "../../attachment/service.js";
import { SqliteImageRequestProjection } from "../../image-generation/sqlite-request-projection.js";
import type { NativeBranchScope } from "../history/native-queries.js";
import { nativePageIdentities } from "../history/native-entry-page.js";

/**
 * Reads an unloaded Session's product/history view, including indexed plans and page-scoped images.
 * This never constructs Pi, restores interactions or grants execution permission to inherited history.
 */
export function readUnloadedSessionSnapshot(
  repository: SessionRepository,
  sessionId: string,
  activeRun: RunSummary | null,
  attachments: AttachmentService,
): SessionSnapshot {
  const metadata = repository.getSession(sessionId);
  if (!metadata) throw new SessionNotFoundError();
  const history = repository.runtime.history.page(sessionId);
  let branch: NativeBranchScope | undefined;
  const readBranch = () =>
    (branch ??= readPlanBranchScope(repository.runtime, sessionId, history.leafId));
  return {
    session: toSession(metadata),
    currentPlanId: readStoredSessionCurrentPlanId(
      repository.runtime,
      sessionId,
      history.leafId,
      readBranch,
    ),
    planPage: readSessionPlanPage(repository.runtime, sessionId, history.leafId),
    imageRequests: new SqliteImageRequestProjection(
      repository.runtime,
      sessionId,
      history.leafId,
      attachments,
      () => readBranch().entryIds,
    ).project(nativePageIdentities(history)),
    activeRun,
    currentTaskGroup: repository.runtime.taskGroups.current(sessionId),
    latestRecordId: repository.runtime.latestRecordId(sessionId),
    entries: history.entries,
    ...(history.entryReferences
      ? { entryReferences: history.entryReferences, entryOrder: history.entryOrder }
      : {}),
    historyCursor: history.nextCursor,
    leadingContinuation: history.leadingContinuation,
    leafId: history.leafId,
    isStreaming: false,
    isCompacting: false,
    streamingMessage: null,
    steering: [],
    followUp: [],
    pendingToolCallIds: [],
    pendingUiRequest: null,
    titleGenerationError: null,
    mode: metadata.mode,
  };
}
