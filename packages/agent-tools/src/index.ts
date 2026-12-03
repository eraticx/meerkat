import type { AgentToolSet } from "@meerkat/tool-execution";

import { createCommandTool } from "./command-tool.js";
export { cleanupCommandOutputDirectory } from "./command-executor.js";
import type { CommandPrefix } from "./command-permission.js";
import { createEnvironmentTool } from "./environment-tool.js";
import { createFileTools } from "./filesystem-tools.js";
import type {
  NativeFileToolFactories,
  NativeFileMutationObserver,
} from "./filesystem-native-contracts.js";
export { createFilePermission } from "./filesystem-discovery-permission.js";
export type {
  NativeFileToolFactories,
  NativeFileMutation,
  NativeFileMutationObserver,
} from "./filesystem-native-contracts.js";
export {
  createLocalFindOperations,
  type FileFindOperations,
} from "./filesystem-find-operations.js";
export { selectAgentTools } from "./tool-selection.js";
export { createTodoWriteTool, createTodoReadTool } from "./todo-write-tool.js";
import { createWebFetchTool } from "./web-fetch-tool.js";
import { createWebSearchTool } from "./web-search-tool.js";
import { createCanonicalRootResolver } from "./workspace-path.js";

export * from "./command-permission.js";
export * from "./path-safety.js";
export { ensureProcessPath, resolveLoginShellPath } from "./command-environment.js";
export { getRipgrepPath, validateRipgrep } from "./ripgrep.js";

/**
 * Creates local-environment, coding and public-web tools for one canonical workspace root.
 *
 * Existing files are handled by Pi's native read/edit/write operations; workspace boundaries remain
 * permission-gated while external paths and risky commands still require approval.
 *
 * @param rootPath - Absolute workspace directory selected or created for the Session.
 * @param nativeFactories - Backend-supplied Pi factories for file reading and mutation.
 * @param isCommandAllowed - Optional persisted command-prefix matcher supplied by the host.
 * @param commandOutputDirectory - Optional host-owned directory for retained full command output.
 * @param modelName - Optional external model identifier forwarded to web search routing.
 * @param webSearchSessionId - Optional stable Session identifier for web search routing.
 * @param onFileMutation - Receives completed native writes and verified, bounded Bash removals.
 * @param additionalRoots - Canonical user-approved attached directories; relative paths still use rootPath.
 * @returns Local-environment, workspace, public-web and command tools; Session state tools are Host-owned.
 */
export function createCodingTools(
  rootPath: string,
  nativeFactories: NativeFileToolFactories,
  isCommandAllowed?: (commands: readonly CommandPrefix[]) => boolean | Promise<boolean>,
  commandOutputDirectory?: string,
  modelName?: string,
  webSearchSessionId?: string,
  onFileMutation?: NativeFileMutationObserver,
  additionalRoots: readonly string[] = [],
): AgentToolSet {
  const getCanonicalRoot = createCanonicalRootResolver(rootPath);
  return {
    ...createFileTools(
      rootPath,
      getCanonicalRoot,
      nativeFactories,
      onFileMutation,
      additionalRoots,
    ),
    environment: createEnvironmentTool(),
    websearch: createWebSearchTool({
      ...(webSearchSessionId ? { sessionId: webSearchSessionId } : {}),
      ...(modelName ? { modelName } : {}),
    }),
    webfetch: createWebFetchTool(),
    bash: createCommandTool(
      getCanonicalRoot,
      isCommandAllowed,
      commandOutputDirectory,
      additionalRoots,
      onFileMutation
        ? { onMutation: onFileMutation, withMutationQueue: nativeFactories.withMutationQueue }
        : undefined,
    ),
  };
}
export * from "./image-generation-tool.js";
