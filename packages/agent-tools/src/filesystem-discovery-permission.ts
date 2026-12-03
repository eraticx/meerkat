import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentToolPermission } from "@meerkat/tool-execution";

import { isSensitivePath, SENSITIVE_PATH_REASON } from "./path-safety.js";
import {
  createCanonicalRootResolver,
  isWorkspacePath,
  resolvePotentialPath,
} from "./workspace-path.js";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/gu;

/**
 * Creates a permission policy for native file tools using Pi's path normalization.
 *
 * @param rootPath - Absolute workspace root used to resolve relative tool paths.
 * @param kind - Read or edit permission applied to the normalized target.
 * @param additionalRoots - Canonical attached directories approved as part of this workspace.
 * @returns A policy allowing registered roots and requesting approval for external or sensitive paths.
 */
export function createFilePermission(
  rootPath: string,
  kind: "read" | "edit",
  additionalRoots: readonly string[] = [],
): AgentToolPermission {
  const getCanonicalRoot = createCanonicalRootResolver(rootPath);
  return {
    kind,
    check: async (input: unknown) => {
      const rawPath =
        input && typeof input === "object" && "path" in input ? input.path : undefined;
      const inputPath = normalizeNativeFilePath(
        typeof rawPath === "string" && rawPath ? rawPath : ".",
      );
      const root = await getCanonicalRoot();
      if (!(await isWorkspacePath(root, inputPath, additionalRoots))) {
        return { behavior: "ask", reason: "目标路径位于工作区外。" };
      }
      const resolvedPath = await resolvePotentialPath(resolve(root, inputPath));
      if (isSensitivePath(inputPath) || isSensitivePath(resolvedPath)) {
        return { behavior: "ask", reason: SENSITIVE_PATH_REASON };
      }
      return { behavior: "allow" };
    },
  };
}

/** Normalizes model paths exactly as Pi's native `ls` and `find` do before execution. */
export function normalizeNativeFilePath(inputPath: string): string {
  let normalized = inputPath.replace(UNICODE_SPACES, " ");
  if (normalized.startsWith("@")) normalized = normalized.slice(1);
  if (process.platform === "win32") normalized = normalizeWindowsShellPath(normalized);
  if (normalized === "~") return homedir();
  if (
    normalized.startsWith("~/") ||
    (process.platform === "win32" && normalized.startsWith("~\\"))
  ) {
    return join(homedir(), normalized.slice(2));
  }
  return /^file:\/\//u.test(normalized) ? fileURLToPath(normalized) : normalized;
}

function normalizeWindowsShellPath(inputPath: string): string {
  if (!inputPath.startsWith("/") || inputPath.startsWith("//") || inputPath.includes("\\")) {
    return inputPath;
  }
  const match = inputPath.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/iu);
  if (!match) return inputPath;
  const suffix = match[2]?.replaceAll("/", "\\");
  return `${match[1]?.toUpperCase()}:\\${suffix ?? ""}`;
}
