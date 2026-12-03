import type { PiSessionEntry } from "@meerkat/protocol";

/** A real invocation is scoped by Session and its declaring Assistant; toolCallId alone is never a view key. */
export function toolViewKey(sessionId: string, messageId: string, toolCallId: string): string {
  return JSON.stringify(["call", sessionId, messageId, toolCallId]);
}

/** Unbound results and streaming parameter previews have display-only identities, never saved call identities. */
export function transientToolViewKey(
  sessionId: string,
  kind: "result" | "preview",
  entryId: string,
  toolCallId: string,
): string {
  return JSON.stringify([kind, sessionId, entryId, toolCallId]);
}

type Assistant = Extract<PiSessionEntry, { type: "message" }>["message"];
type Call = Extract<
  Extract<Assistant, { role: "assistant" }>["content"][number],
  { type: "toolCall" }
>;
type Result = Extract<Assistant, { role: "toolResult" }>;

interface BranchCall {
  key: string;
  messageId: string;
  call: Call;
}

/** Read-only ownership indexes shared by reducers and rendering for the same immutable loaded branch. */
export interface BranchToolIndex {
  calls: ReadonlyMap<string, BranchCall>;
  results: ReadonlyMap<
    string,
    { key: string; messageId?: string; entryId: string; result: Result }
  >;
  resultKeys: ReadonlyMap<string, string>;
  active: ReadonlyMap<string, BranchCall>;
}

const branchIndexes = new WeakMap<
  readonly PiSessionEntry[],
  { sessionId: string; index: BranchToolIndex }
>();

/** Indexes a loaded branch once; orphan results keep Entry identities and superseded indexes have weak ownership. */
export function indexBranchTools(
  sessionId: string,
  branch: readonly PiSessionEntry[],
): BranchToolIndex {
  const cached = branchIndexes.get(branch);
  if (cached?.sessionId === sessionId) return cached.index;
  const calls = new Map<string, { key: string; messageId: string; call: Call }>();
  const results = new Map<
    string,
    { key: string; messageId?: string; entryId: string; result: Result }
  >();
  const resultKeys = new Map<string, string>();
  let active = new Map<string, { key: string; messageId: string; call: Call }>();
  for (const entry of branch) {
    if (entry.type === "message" && entry.message.role === "assistant") {
      active = new Map();
      for (const call of entry.message.content) {
        if (call.type !== "toolCall") continue;
        const value = { key: toolViewKey(sessionId, entry.id, call.id), messageId: entry.id, call };
        calls.set(value.key, value);
        active.set(call.id, value);
      }
    } else if (entry.type === "message" && entry.message.role === "toolResult") {
      const result = entry.message;
      const declaration = active.get(result.toolCallId);
      const matched =
        declaration?.call.name === result.toolName && !results.has(declaration.key)
          ? declaration
          : undefined;
      const key =
        matched?.key ?? transientToolViewKey(sessionId, "result", entry.id, result.toolCallId);
      resultKeys.set(entry.id, key);
      results.set(key, {
        key,
        entryId: entry.id,
        result,
        ...(matched ? { messageId: matched.messageId } : {}),
      });
    } else if (
      entry.type === "message" ||
      entry.type === "custom_message" ||
      entry.type === "compaction" ||
      entry.type === "branch_summary"
    ) {
      active = new Map();
    }
  }
  const index = { calls, results, resultKeys, active };
  branchIndexes.set(branch, { sessionId, index });
  return index;
}
