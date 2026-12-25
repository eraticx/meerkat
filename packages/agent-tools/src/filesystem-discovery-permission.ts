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
const NARROW_NO_BREAK_SPACE = "\u202F";

/**
 * Creates a permission policy for native file tools aligned with Pi 1.11's path resolution.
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
      const target = typeof rawPath === "string" && rawPath ? rawPath : ".";
      const root = await getCanonicalRoot();
      for (const candidatePath of collectNativeFileCandidates(target)) {
        if (!(await isWorkspacePath(root, candidatePath, additionalRoots))) {
          return { behavior: "ask", reason: "目标路径位于工作区外。" };
        }
        const resolvedPath = await resolvePotentialPath(resolve(root, candidatePath));
        if (isSensitivePath(candidatePath) || isSensitivePath(resolvedPath)) {
          return { behavior: "ask", reason: SENSITIVE_PATH_REASON };
        }
      }
      return { behavior: "allow" };
    },
  };
}

/** Normalizes model paths as Pi 1.11's native file tools do, keeping leading `@` and Unicode spaces. */
export function normalizeNativeFilePath(inputPath: string): string {
  let normalized = inputPath;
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

/** Enumerates the normalized spelling and fallback variants Pi 1.11 probes for existing entries. */
function collectNativeFileCandidates(inputPath: string): string[] {
  const candidates = new Set<string>();
  const spellings = /^file:\/\//u.test(inputPath)
    ? expandPathSpellings(fileURLToPath(inputPath))
    : expandPathSpellings(inputPath).map((spelling) => normalizeNativeFilePath(spelling));
  for (const candidate of spellings) {
    candidates.add(candidate);
  }
  return [...candidates];
}

function expandPathSpellings(path: string): string[] {
  const plainSpaces = path.replace(UNICODE_SPACES, " ");
  return plainSpaces === path
    ? expandMacOsVariants(path)
    : [...expandMacOsVariants(path), ...expandMacOsVariants(plainSpaces)];
}

function expandMacOsVariants(path: string): string[] {
  const decomposed = path.normalize("NFD");
  return [
    path,
    path.replace(/ (AM|PM)\./giu, `${NARROW_NO_BREAK_SPACE}$1.`),
    decomposed,
    path.replaceAll("'", "\u2019"),
    decomposed.replaceAll("'", "\u2019"),
  ];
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
