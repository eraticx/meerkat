import {
  createReadToolDefinition,
  createEditToolDefinition,
  createWriteToolDefinition,
  detectSupportedImageMimeTypeFromFile,
  withFileMutationQueue,
} from "@earendil-works/pi-coding-agent";
import type { NativeFileToolFactories } from "@meerkat/agent-tools";

/** Supplies public Pi factories; shared tools inject workspace authorization and filesystem hooks. */
export function createPiFileToolFactories(rootPath: string): NativeFileToolFactories {
  return {
    read: (operations) =>
      createReadToolDefinition(rootPath, {
        operations: { ...operations, detectImageMimeType: detectSupportedImageMimeTypeFromFile },
      }),
    edit: (operations) => createEditToolDefinition(rootPath, { operations }),
    write: (operations) => createWriteToolDefinition(rootPath, { operations }),
    withMutationQueue: withFileMutationQueue,
    detectImage: detectSupportedImageMimeTypeFromFile,
  };
}
