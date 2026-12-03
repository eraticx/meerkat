import {
  CONTINUATION_ENTRY_TYPE,
  type PiSessionEntry,
  type ResponseFileChange,
  type ResponseFileChangesData,
  type ResponseFileOperation,
  type ResponseFileOperationsData,
} from "@meerkat/protocol";

import type { ResponseGroup } from "@/features/session/state/session-continuation";

const MAX_RECORDED_FILES = 500;
const MAX_RECORDED_OPERATIONS = 500;
const MAX_PATCH_CHARACTERS = 1_048_576;

/**
 * Places actual tool changes beneath the last Assistant in their turn, including continuation.
 * Only user input, visible custom messages and branch summaries close a turn; automatic
 * compaction inside a running turn keeps its changes in the same turn.
 * Unloaded source Entries never borrow a new turn.
 */
export function attachResponseFileChanges(
  branch: readonly PiSessionEntry[],
  owners: ReadonlyMap<string, ResponseGroup>,
  changes: readonly ResponseFileChangesData[],
): void {
  const turnOwners = new Map<string, ResponseGroup>();
  let assistants: string[] = [];
  const finishTurn = () => {
    const last = assistants.at(-1);
    const owner = last ? owners.get(last) : undefined;
    if (owner) for (const entryId of assistants) turnOwners.set(entryId, owner);
    assistants = [];
  };
  for (const entry of branch) {
    if (
      entry.type === "branch_summary" ||
      (entry.type === "message" && entry.message.role === "user") ||
      (entry.type === "custom_message" && entry.customType !== CONTINUATION_ENTRY_TYPE)
    ) {
      finishTurn();
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      assistants.push(entry.id);
    }
  }
  finishTurn();

  const operationsByOwner = new Map<ResponseGroup, ResponseFileOperationsData[]>();
  for (const record of changes) {
    const owner = turnOwners.get(record.targetEntryId);
    if (!owner) continue;
    const records = operationsByOwner.get(owner) ?? [];
    records.push(record);
    operationsByOwner.set(owner, records);
  }
  for (const [owner, records] of operationsByOwner) {
    owner.fileChanges.push(summarizeOperations(owner.id, records));
  }
}

/**
 * Aggregates actual operations by call and path, retaining unknown counts and final file status.
 * Initial existence distinguishes a new file from a pre-existing file deleted then recreated.
 */
function summarizeOperations(
  targetEntryId: string,
  records: readonly ResponseFileOperationsData[],
): ResponseFileOperationsData {
  const filesByPath = new Map<string, ResponseFileChange>();
  const initiallyPresent = new Map<string, boolean>();
  const seen = new Set<string>();
  const allOperations: ResponseFileOperation[] = [];
  let additions = 0;
  let deletions = 0;
  let lineCountsIncomplete = records.some((record) => record.lineCountsIncomplete);
  for (const record of records) {
    for (const operation of record.operations) {
      const identity = JSON.stringify([
        record.targetEntryId,
        operation.toolCallId,
        operation.path,
        operation.previousPath,
      ]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      allOperations.push(operation);
      lineCountsIncomplete ||= operation.additions === null || operation.deletions === null;
      additions += operation.additions ?? 0;
      deletions += operation.deletions ?? 0;
      const file = filesByPath.get(operation.path);
      const existed = initiallyPresent.get(operation.path) ?? operation.kind !== "added";
      initiallyPresent.set(operation.path, existed);
      const kind =
        operation.kind === "deleted"
          ? "deleted"
          : operation.kind === "added" || operation.kind === "modified"
            ? existed
              ? "modified"
              : "added"
            : operation.kind;
      filesByPath.set(operation.path, {
        path: operation.path,
        previousPath: operation.previousPath,
        kind,
        additions:
          file?.additions === null || operation.additions === null
            ? null
            : (file?.additions ?? 0) + operation.additions,
        deletions:
          file?.deletions === null || operation.deletions === null
            ? null
            : (file?.deletions ?? 0) + operation.deletions,
      });
    }
  }

  const files = [...filesByPath.values()].slice(0, MAX_RECORDED_FILES);
  const includedPaths = new Set(files.map(({ path }) => path));
  const operations: ResponseFileOperation[] = [];
  let remaining = MAX_PATCH_CHARACTERS;
  let patchTruncated = records.some((record) => record.patchTruncated);
  for (const operation of allOperations) {
    if (!includedPaths.has(operation.path) || operations.length >= MAX_RECORDED_OPERATIONS) {
      patchTruncated = true;
      continue;
    }
    const patch = operation.patch.slice(0, remaining);
    const truncated = operation.patchTruncated || patch.length < operation.patch.length;
    patchTruncated ||= truncated;
    remaining -= patch.length;
    operations.push({ ...operation, patch, patchTruncated: truncated });
  }
  return {
    version: 1,
    targetEntryId,
    totalFiles: filesByPath.size,
    omittedFiles: filesByPath.size - files.length,
    additions,
    deletions,
    files,
    operations,
    patchTruncated,
    ...(records.some((record) => record.captureTruncated) ? { captureTruncated: true } : {}),
    ...(lineCountsIncomplete ? { lineCountsIncomplete: true } : {}),
  };
}
