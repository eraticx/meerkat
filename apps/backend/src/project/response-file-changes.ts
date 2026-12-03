import { isAbsolute, relative, sep } from "node:path";

import { generateUnifiedPatch, type SessionManager } from "@earendil-works/pi-coding-agent";
import type { NativeFileMutationObserver } from "@meerkat/agent-tools";
import {
  RESPONSE_FILE_OPERATIONS_ENTRY_TYPE,
  responseFileChangeSchema,
  responseFileOperationsDataSchema,
} from "@meerkat/protocol";

import type { SessionToolCalls } from "../session/tools/tool-call-identity.js";

const MAX_PATCH_BYTES = 1_048_576;

/**
 * Persists actual writes/removals independently of the originating tool's success.
 * Hooks supply immutable content or verified absence; unavailable text never implies an absent file.
 * Changes outside the primary and attached roots are excluded; later disk changes are never read.
 * @param calls - Explicit Pi parent identities used to attribute nested edits to the root response.
 * @param additionalRoots - Canonical attached roots whose changes retain absolute file references.
 */
export function createResponseFileMutationObserver(
  manager: SessionManager,
  calls: SessionToolCalls,
  additionalRoots: readonly string[] = [],
): NativeFileMutationObserver {
  return (mutation) => {
    if (mutation.before === mutation.after) return;
    const localPath = relative(manager.getCwd(), mutation.path);
    const contained = (path: string) =>
      path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
    const primary = contained(localPath);
    if (!primary && !additionalRoots.some((root) => contained(relative(root, mutation.path))))
      return;
    const parsedPath = responseFileChangeSchema.shape.path.safeParse(
      (primary ? localPath : mutation.path).split(sep).join("/"),
    );
    if (!parsedPath.success) return;

    const path = parsedPath.data;
    const textAvailable = mutation.before !== undefined;
    const patch = textAvailable
      ? generateUnifiedPatch(path, mutation.before ?? "", mutation.after ?? "")
      : "";
    const stats = textAvailable ? countPatchLines(patch) : { additions: null, deletions: null };
    const file = {
      path,
      previousPath: null,
      kind:
        mutation.after === null
          ? ("deleted" as const)
          : mutation.before === null
            ? ("added" as const)
            : ("modified" as const),
      ...stats,
    };
    const bytes = Buffer.from(patch, "utf8");
    const patchTruncated = bytes.byteLength > MAX_PATCH_BYTES;
    const data = responseFileOperationsDataSchema.parse({
      version: 1,
      targetEntryId: calls.resolve(mutation.toolCallId).messageId,
      totalFiles: 1,
      omittedFiles: 0,
      additions: stats.additions ?? 0,
      deletions: stats.deletions ?? 0,
      files: [file],
      patchTruncated,
      ...(mutation.captureTruncated ? { captureTruncated: true } : {}),
      ...(!textAvailable ? { lineCountsIncomplete: true } : {}),
      operations: [
        {
          ...file,
          toolCallId: mutation.toolCallId,
          toolName: mutation.toolName,
          ...(mutation.diffUnavailableReason
            ? { diffUnavailableReason: mutation.diffUnavailableReason }
            : {}),
          patch: patchTruncated
            ? bytes
                .subarray(0, MAX_PATCH_BYTES)
                .toString("utf8")
                .replace(/\uFFFD$/u, "")
            : patch,
          patchTruncated,
        },
      ],
    });
    manager.appendCustomEntry(RESPONSE_FILE_OPERATIONS_ENTRY_TYPE, data);
  };
}

/** Counts hunk lines before truncation, keeping patch headers and newline markers out of totals. */
function countPatchLines(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@ ")) inHunk = true;
    else if (inHunk && line.startsWith("+")) additions += 1;
    else if (inHunk && line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}
