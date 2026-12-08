import {
  createReadToolDefinition,
  createEditToolDefinition,
  createWriteToolDefinition,
  detectSupportedImageMimeTypeFromFile,
  formatSize,
  truncateHead,
  withFileMutationQueue,
  type ReadOperations,
} from "@earendil-works/pi-coding-agent";
import type { NativeFileToolFactories } from "@meerkat/agent-tools";

/**
 * Reuses the authorized file snapshot when Pi finds that a text offset is past EOF.
 * @param rootPath Workspace root used by Pi for path resolution.
 * @param operations Workspace-guarded filesystem hooks and Pi image detection.
 * @returns The native read with a bounded full-text fallback; other read errors propagate.
 */
function createWorkspaceReadTool(rootPath: string, operations: ReadOperations) {
  const read = createReadToolDefinition(rootPath, { operations });
  return {
    ...read,
    description: `${read.description} If a text offset is past the end of the file, the tool returns the file from line 1 under the usual output caps, ignoring the requested limit.`,
    async execute(...args: Parameters<typeof read.execute>) {
      const [, { offset }, signal] = args;
      if (offset === undefined || offset <= 1) return read.execute(...args);

      // Keep the bytes local to this invocation so parallel reads cannot share snapshots.
      let snapshot: Buffer | undefined;
      const rangedRead = createReadToolDefinition(rootPath, {
        operations: {
          ...operations,
          async readFile(path) {
            snapshot = await operations.readFile(path);
            return snapshot;
          },
        },
      });
      try {
        return await rangedRead.execute(...args);
      } catch (error) {
        if (!snapshot || signal?.aborted || !(error instanceof Error)) throw error;
        // Pi has no typed EOF error; only its exact text-range diagnostic permits fallback.
        const match = /^Offset (\d+) is beyond end of file \((\d+) lines total\)$/u.exec(
          error.message,
        );
        if (!match || Number(match[1]) !== offset || Number(match[2]) >= offset) throw error;

        const truncation = truncateHead(snapshot.toString("utf8"));
        let text = truncation.content;
        if (truncation.firstLineExceedsLimit) {
          text = `[Line 1 exceeds the ${formatSize(truncation.maxBytes)} output limit.]`;
        } else if (truncation.truncated) {
          text += `\n\n[Showing lines 1-${truncation.outputLines} of ${truncation.totalLines}. Output truncated.]`;
        }
        return {
          content: [{ type: "text" as const, text }],
          details: truncation.truncated ? { truncation } : undefined,
          structuredContent: text,
        };
      }
    },
  };
}

/** Supplies public Pi factories; shared tools inject workspace authorization and filesystem hooks. */
export function createPiFileToolFactories(rootPath: string): NativeFileToolFactories {
  return {
    read: (operations) =>
      createWorkspaceReadTool(rootPath, {
        ...operations,
        detectImageMimeType: detectSupportedImageMimeTypeFromFile,
      }),
    edit: (operations) => createEditToolDefinition(rootPath, { operations }),
    write: (operations) => createWriteToolDefinition(rootPath, { operations }),
    withMutationQueue: withFileMutationQueue,
    detectImage: detectSupportedImageMimeTypeFromFile,
  };
}
