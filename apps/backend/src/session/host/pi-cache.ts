import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { piThinkingLevelSchema } from "@meerkat/protocol";

import { resolvePersistedSessionModel } from "./model-selection.js";
import { readSessionBranchMode } from "../planning/planning.js";
import type { SessionRepository } from "../repository.js";
import { getSessionProjection } from "../history/projection-index.js";
import { sessionEntries, sessionBranch } from "../history/session-history.js";

/** 从已加载 Pi 分支提取含工作模式的列表投影，供变更后持久化或启动修复。 */
export function capturePiCache(
  manager: SessionManager,
): Parameters<SessionRepository["refreshPiCache"]>[1] {
  const header = manager.getHeader();
  if (!header) throw new Error("Pi Session has no persisted identity.");
  const index = getSessionProjection(manager);
  if (index) {
    const branch = index.state();
    return {
      title: index.title,
      model: branch.model,
      thinkingLevel: branch.thinkingLevel,
      mode: branch.mode,
      createdAt: new Date(header.timestamp),
      updatedAt: new Date(index.updatedAt),
    };
  }
  const entries = [...sessionEntries(manager)];
  const branch = [...sessionBranch(manager)];
  const thinking = branch.findLast((entry) => entry.type === "thinking_level_change");
  return {
    title: manager.getSessionName() ?? null,
    model: resolvePersistedSessionModel(manager),
    thinkingLevel: piThinkingLevelSchema.parse(thinking?.thinkingLevel ?? "off"),
    mode: readSessionBranchMode(branch),
    createdAt: new Date(header.timestamp),
    updatedAt: new Date(entries.at(-1)?.timestamp ?? header.timestamp),
  };
}
