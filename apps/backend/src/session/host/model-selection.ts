import type { Api, Model } from "@earendil-works/pi-ai";
import type { SessionManager } from "@earendil-works/pi-coding-agent";

import { sessionModelSchema, type SessionModel } from "@meerkat/protocol";

import type { SessionModelRuntime } from "./model-runtime.js";
import { getSessionProjection } from "../history/projection-index.js";
import { sessionBranch } from "../history/session-history.js";

/**
 * Resolves the product model selection from persisted Pi model-change entries.
 *
 * Pi assistant messages may contain adapter provider/model identifiers rather than
 * Meerkat's configured UUID pair. The model-change entry is the authoritative
 * selection for Desktop and is validated before crossing the Session API boundary.
 *
 * @param manager - Pi Session manager whose active branch is inspected.
 * @returns The persisted model selection, or null when no valid selection exists.
 */
export function resolvePersistedSessionModel(manager: SessionManager): SessionModel | null {
  const projection = getSessionProjection(manager);
  if (projection) return projection.state().model;
  const branch = [...sessionBranch(manager)];
  let modelChange: SessionModel | null = null;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (entry?.type !== "model_change") continue;
    const candidate = { provider: entry.provider, modelId: entry.modelId };
    modelChange = sessionModelSchema.safeParse(candidate).success ? candidate : null;
    break;
  }
  return modelChange;
}

/** 恢复当前分支模型；模型已不可用时采用当前默认聊天模型。 */
export async function resolveRuntimeModel(
  requested: Model<Api> | undefined,
  manager: SessionManager,
  models: SessionModelRuntime,
): Promise<Model<Api> | null> {
  if (requested) return requested;
  const stored = resolvePersistedSessionModel(manager);
  const resolved = stored ? await models.resolve(stored.provider, stored.modelId) : null;
  return resolved?.model ?? models.resolveDefault();
}
