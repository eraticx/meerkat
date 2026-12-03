import {
  QUOTED_USER_ENTRY_TYPE,
  quotedUserEntryDataSchema,
  type PiSessionEntry,
  type QuotedUserMessage,
} from "@meerkat/protocol";

/** Resolves only branch-local, target-bound quote metadata; unmarked user text is never parsed. */
export function quotedUserMessages(
  branch: readonly PiSessionEntry[],
): ReadonlyMap<string, QuotedUserMessage> {
  const userEntries = new Set(
    branch.flatMap((entry) =>
      entry.type === "message" && entry.message.role === "user" ? [entry.id] : [],
    ),
  );
  const quoted = new Map<string, QuotedUserMessage>();
  for (const entry of branch) {
    if (entry.type !== "custom" || entry.customType !== QUOTED_USER_ENTRY_TYPE) continue;
    const result = quotedUserEntryDataSchema.safeParse(entry.data);
    if (
      !result.success ||
      entry.parentId !== result.data.targetEntryId ||
      !userEntries.has(result.data.targetEntryId)
    )
      continue;
    quoted.set(result.data.targetEntryId, {
      body: result.data.body,
      quotes: result.data.quotes,
    });
  }
  return quoted;
}
