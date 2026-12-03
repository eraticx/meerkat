import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { imageCustomResultDetails, type ToolEntryIdentity } from "@meerkat/protocol";

export type ImageResultEntry = Extract<SessionEntry, { type: "message" }>;

/** An indexed result identity; the immutable native body is loaded only after projection admission. */
export interface ImageResultRecord {
  id: string;
  toolCallId: string;
  toolName: string;
  originSessionId: string;
  customIdentity: ToolEntryIdentity | null;
  readDetails: () => unknown;
}

/** Wraps an already validated Host result without cloning its details or reading another body. */
export function imageResultRecord(
  entry: ImageResultEntry,
  originSessionId: string,
): ImageResultRecord {
  if (entry.message.role !== "toolResult") throw new Error("Image result is not a ToolResult.");
  const message = entry.message;
  return {
    id: entry.id,
    toolCallId: entry.message.toolCallId,
    toolName: entry.message.toolName,
    originSessionId,
    customIdentity: null,
    readDetails: () => message.details,
  };
}

/** Wraps an actual nested batch result; original Custom namespaces remain intact in inherited history. */
export function customImageResultRecord(
  entry: Extract<SessionEntry, { type: "custom" }>,
  identity: ToolEntryIdentity,
): ImageResultRecord {
  return {
    id: entry.id,
    toolCallId: identity.toolCallId,
    toolName: "generate_images",
    originSessionId: identity.sessionId,
    customIdentity: identity,
    readDetails: () => imageCustomResultDetails(entry, identity),
  };
}
