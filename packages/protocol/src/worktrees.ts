import { z } from "zod";

/**
 * Formats a portable, readable directory component with a stable eight-character suffix.
 * @param name - Project or branch label; separators and punctuation become hyphens, with a 48-character limit.
 * @param identifier - A compact/standard UUID or an existing eight-character hexadecimal suffix.
 * @returns A single directory name; empty labels use `worktree`, without altering the Git branch itself.
 */
export function worktreeDirectoryName(name: string, identifier: string): string {
  const label =
    Array.from(
      name
        .normalize("NFC")
        .replace(/[^\p{L}\p{N}_-]+/gu, "-")
        .replace(/-+/g, "-"),
    )
      .slice(0, 48)
      .join("")
      .replace(/^-+|-+$/g, "") || "worktree";
  return `${label}-${identifier.replaceAll("-", "").slice(0, 8)}`;
}

/** Absolute directory supplied by the user or returned by Git; canonicalized by Backend. */
export const worktreePathSchema = z
  .string()
  .min(1)
  .max(4_096)
  .refine((path) => !path.includes("\0"))
  .refine(
    (path) => path.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\"),
    "Expected an absolute worktree path.",
  );

/** Optional execution directory; omission uses the registered project root. */
export const projectWorkspaceQuerySchema = z
  .object({ worktreePath: worktreePathSchema.optional() })
  .strict();

/** A Git-registered working tree, including unavailable entries for recovery. */
export const gitWorktreeSchema = z
  .object({
    path: worktreePathSchema,
    branch: z.string().nullable(),
    head: z.string(),
    isMain: z.boolean(),
    detached: z.boolean(),
    locked: z.boolean(),
    prunable: z.boolean(),
    available: z.boolean(),
  })
  .strict();
export type GitWorktree = z.infer<typeof gitWorktreeSchema>;

/** Management capability and a suggested full path; reading never creates a directory. */
export const listProjectWorktreesResponseSchema = z
  .object({
    supported: z.boolean(),
    reason: z.string().nullable(),
    /** Default project directory plus `worktree-<8 hex chars>`; the label may be replaced by the branch. */
    suggestedPath: worktreePathSchema,
    worktrees: z.array(gitWorktreeSchema),
  })
  .strict();
export type ProjectWorktrees = z.infer<typeof listProjectWorktreesResponseSchema>;

/** Explicit creation of a new branch at a resolved commit, optionally in a user-chosen directory. */
export const createProjectWorktreeRequestSchema = z
  .object({
    branch: z.string().trim().min(1).max(256),
    startPoint: z.string().trim().min(1).max(256).default("HEAD"),
    targetPath: worktreePathSchema.optional(),
    worktreePath: worktreePathSchema.optional(),
  })
  .strict();
export type CreateProjectWorktreeRequest = z.infer<typeof createProjectWorktreeRequestSchema>;
export const createProjectWorktreeResponseSchema = z
  .object({ worktree: gitWorktreeSchema })
  .strict();

/** Selects an exact Git-registered directory for removal preview. */
export const previewWorktreeRemovalRequestSchema = z.object({ path: worktreePathSchema }).strict();
export const worktreeRemovalPreviewSchema = z
  .object({
    worktree: gitWorktreeSchema,
    blockers: z.array(z.string()),
    sessions: z.array(
      z
        .object({ sessionId: z.string(), name: z.string().nullable(), archived: z.boolean() })
        .strict(),
    ),
    ignoredPaths: z.array(z.string()).max(20),
    ignoredCount: z.number().int().nonnegative(),
    /** Fingerprint of the reviewed directory state; removal rechecks it. */
    revision: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type WorktreeRemovalPreview = z.infer<typeof worktreeRemovalPreviewSchema>;
export const previewWorktreeRemovalResponseSchema = z
  .object({ preview: worktreeRemovalPreviewSchema })
  .strict();

/** Removes only a clean, unreferenced linked worktree; there is deliberately no force option. */
export const removeProjectWorktreeRequestSchema = z
  .object({
    path: worktreePathSchema,
    revision: worktreeRemovalPreviewSchema.shape.revision,
    confirmIgnoredFiles: z.boolean().default(false),
  })
  .strict();
export type RemoveProjectWorktreeRequest = z.infer<typeof removeProjectWorktreeRequestSchema>;
