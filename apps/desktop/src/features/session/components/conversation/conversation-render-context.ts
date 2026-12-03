import {
  CONTINUATION_ENTRY_TYPE,
  IMAGE_GENERATION_TOOL,
  type ImageRequestState,
  type PiSessionEntry,
  type SessionPlan,
} from "@meerkat/protocol";
import { toolViewKey, type BranchToolIndex } from "@/features/session/state/session-tool-identity";
import type { SessionToolView } from "@/features/session/state/session-store";

/**
 * Builds immutable branch/product lookups once per committed view or tool-state change.
 * Streaming text reuses these identities and projected tool trees without revisiting historical bodies.
 */
export function createConversationRenderContext(
  sessionId: string,
  branch: readonly PiSessionEntry[],
  tools: Readonly<Record<string, SessionToolView>>,
  plans: readonly SessionPlan[],
  imageRequests: readonly ImageRequestState[],
  callIndex: BranchToolIndex,
) {
  const positions = new Map(branch.map((entry, index) => [entry.id, index]));
  const requestsByCall = new Map<string, ImageRequestState>();
  const nestedImagesByMessage = new Map<string, ImageRequestState[]>();
  const unanchoredImages: ImageRequestState[] = [];
  const byUserCall = new Map<string, string[]>();
  let userId: string | null = null;
  for (const entry of branch) {
    if (entry.type === "message" && entry.message.role === "user") userId = entry.id;
    else if (entry.type === "custom_message") userId = null;
    if (!userId || entry.type !== "message" || entry.message.role !== "assistant") continue;
    for (const block of entry.message.content) {
      if (block.type !== "toolCall" || block.name !== IMAGE_GENERATION_TOOL) continue;
      const lookup = JSON.stringify([userId, block.id]);
      const keys = byUserCall.get(lookup) ?? [];
      keys.push(toolViewKey(sessionId, entry.id, block.id));
      byUserCall.set(lookup, keys);
    }
  }
  for (const state of imageRequests) {
    const identity = state.toolIdentity ?? state.invocationReference?.parent;
    if (
      !state.onCurrentBranch ||
      !(
        (state.userEntryId && positions.has(state.userEntryId)) ||
        (identity && positions.has(identity.messageId)) ||
        (state.toolResultEntryId && positions.has(state.toolResultEntryId))
      )
    )
      continue;
    const resultKey = state.toolResultEntryId
      ? callIndex.resultKeys.get(state.toolResultEntryId)
      : undefined;
    const candidates =
      state.userEntryId && state.toolCallId
        ? byUserCall.get(JSON.stringify([state.userEntryId, state.toolCallId]))
        : undefined;
    const key = resultKey ?? (candidates?.length === 1 ? candidates[0] : undefined);
    if (key) requestsByCall.set(key, state);
    else {
      if (
        !identity ||
        identity.sessionId !== state.originSessionId ||
        identity.runId !== state.userEntryId ||
        identity.toolCallId !== state.toolCallId
      )
        continue;
      requestsByCall.set(toolViewKey(sessionId, identity.messageId, identity.toolCallId), state);
      if (positions.has(identity.messageId)) {
        const images = nestedImagesByMessage.get(identity.messageId) ?? [];
        images.push(state);
        nestedImagesByMessage.set(identity.messageId, images);
      } else unanchoredImages.push(state);
    }
  }
  const childrenByParent = new Map<string, SessionToolView[]>();
  for (const tool of Object.values(tools)) {
    if (!tool.parentKey) continue;
    const children = childrenByParent.get(tool.parentKey) ?? [];
    children.push(tool);
    childrenByParent.set(tool.parentKey, children);
  }
  const projectedTools = new Map<string, SessionToolView>();
  const displayTool = (tool: SessionToolView, inheritedImages = false): SessionToolView => {
    const cacheable = tools[tool.key] === tool;
    const hideImages = inheritedImages || requestsByCall.has(tool.key);
    const cacheKey = JSON.stringify([tool.key, hideImages]);
    const existing = cacheable ? projectedTools.get(cacheKey) : undefined;
    if (existing) return existing;
    const children = childrenByParent.get(tool.key);
    const projected = {
      ...tool,
      ...(hideImages ? { hideImages: true } : {}),
      ...(children ? { children: children.map((child) => displayTool(child, hideImages)) } : {}),
    };
    if (cacheable) projectedTools.set(cacheKey, projected);
    return projected;
  };
  return {
    positions,
    requestsByCall,
    nestedImagesByMessage,
    unanchoredImages,
    displayTool,
    plansById: new Map(plans.map((plan) => [plan.id, plan])),
    knownCalls: callIndex.calls,
    latestTurnBoundary: branch.findLastIndex(
      (entry) =>
        (entry.type === "message" && entry.message.role === "user") ||
        (entry.type === "custom_message" && entry.customType !== CONTINUATION_ENTRY_TYPE),
    ),
  };
}
