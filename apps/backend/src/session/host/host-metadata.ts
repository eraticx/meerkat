import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { piThinkingLevelSchema, type Session } from "@meerkat/protocol";
import type { SessionRecord, SessionRepository } from "../repository.js";
import { resolvePersistedSessionModel } from "./model-selection.js";
import { capturePiCache } from "./pi-cache.js";
import { readSessionMode } from "../planning/planning.js";
import { getSessionProjection } from "../history/projection-index.js";

/** 合并产品归属与已加载 Pi 的实时模型、模式及分支状态，不构建完整模型上下文。 */
export function describeSession(session: AgentSession, metadata: SessionRecord): Session {
  const projection = getSessionProjection(session.sessionManager);
  return {
    sessionId: session.sessionId,
    name: projection ? projection.title : (session.sessionName ?? null),
    projectId: metadata.projectId,
    workDirectory: metadata.workDirectory,
    agentId: metadata.agentId,
    permissionMode: metadata.permissionMode,
    sortOrder: metadata.sortOrder,
    pinned: metadata.pinned,
    archived: metadata.archived,
    model: session.model ? resolvePersistedSessionModel(session.sessionManager) : null,
    thinkingLevel: piThinkingLevelSchema.parse(session.thinkingLevel),
    mode: readSessionMode(session.sessionManager),
    createdAt: metadata.createdAt.toISOString(),
    updatedAt: metadata.updatedAt.toISOString(),
  };
}

/** Restores Pi's view to the durable session leaf when an operation settles. */
export function restoreHostLeaf(session: AgentSession, leafId: string | null): void {
  const manager = session.sessionManager;
  if (manager.getLeafId() === leafId) return;
  if (leafId) manager.branch(leafId);
  else manager.resetLeaf();
  session.refreshContext();
}

/** Refreshes product metadata; tool recovery is owned by the dedicated Run boundaries. */
export function reconcileHostMetadata(
  manager: SessionManager,
  repository: SessionRepository,
): SessionRecord {
  return repository.refreshPiCache(manager.getSessionId(), capturePiCache(manager));
}
