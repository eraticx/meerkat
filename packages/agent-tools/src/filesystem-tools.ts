import type { AgentToolSet } from "@meerkat/tool-execution";

import { createFileGrepTool } from "./filesystem-grep-tool.js";
import { createNativeFileTools } from "./filesystem-native-tools.js";
import type {
  NativeFileToolFactories,
  NativeFileMutationObserver,
} from "./filesystem-native-contracts.js";

/** Composes file tools; the optional observer records completed edit/write mutations only. */
export function createFileTools(
  rootPath: string,
  getCanonicalRoot: () => Promise<string>,
  nativeFactories: NativeFileToolFactories,
  onMutation?: NativeFileMutationObserver,
  additionalRoots: readonly string[] = [],
): AgentToolSet {
  const { read, edit, write } = createNativeFileTools(
    rootPath,
    getCanonicalRoot,
    nativeFactories,
    onMutation,
    additionalRoots,
  );
  return {
    read,
    grep: createFileGrepTool(getCanonicalRoot, additionalRoots),
    edit,
    write,
  };
}
