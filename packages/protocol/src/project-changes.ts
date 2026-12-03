import { z } from "zod";

import { worktreePathSchema } from "./worktrees.js";

const projectChangePathSchema = z
  .string()
  .min(1)
  .max(4_096)
  .refine(
    (path) =>
      !path.includes("\0") &&
      !path.startsWith("/") &&
      !/^[a-zA-Z]:[\\/]/.test(path) &&
      !path.split(/[\\/]/).includes(".."),
  );

/** Git change category shown by the project review UI. */
export const projectChangeKindSchema = z.enum([
  "added",
  "modified",
  "deleted",
  "renamed",
  "copied",
  "conflicted",
]);

export type ProjectChangeKind = z.infer<typeof projectChangeKindSchema>;

/** One changed project file and its line statistics relative to HEAD. */
export const projectChangeSchema = z
  .object({
    path: projectChangePathSchema,
    previousPath: projectChangePathSchema.nullable(),
    kind: projectChangeKindSchema,
    additions: z.number().int().nonnegative().nullable(),
    deletions: z.number().int().nonnegative().nullable(),
    staged: z.boolean(),
    unstaged: z.boolean(),
  })
  .strict();

export type ProjectChange = z.infer<typeof projectChangeSchema>;

/** Entry recording an actual edit/write/removal owned by one persisted ToolCall. */
export const RESPONSE_FILE_OPERATIONS_ENTRY_TYPE = "custom.response.file_operations";

/** One historical file change shown in an Assistant response's review summary. */
export const responseFileChangeSchema = z
  .object({
    path: z.union([projectChangePathSchema, worktreePathSchema]),
    previousPath: z.union([projectChangePathSchema, worktreePathSchema]).nullable(),
    kind: projectChangeKindSchema,
    additions: z.number().int().nonnegative().nullable(),
    deletions: z.number().int().nonnegative().nullable(),
  })
  .strict();

const responseFileChangesSummarySchema = z.object({
  targetEntryId: z.string().min(1),
  totalFiles: z.number().int().positive(),
  omittedFiles: z.number().int().nonnegative(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  files: z.array(responseFileChangeSchema).min(1).max(500),
  patchTruncated: z.boolean(),
  // Optional for v1 history compatibility; true means candidate capture stopped at a bound.
  captureTruncated: z.boolean().optional(),
  // Totals sum known operations only; this flag survives file/operation display limits.
  lineCountsIncomplete: z.boolean().optional(),
});

/** Immutable tool difference, never reconstructed from later disk state. */
export const responseFileOperationSchema = responseFileChangeSchema
  .extend({
    toolCallId: z.string().min(1),
    toolName: z.enum(["edit", "write", "bash"]),
    diffUnavailableReason: z
      .enum(["binary", "too-large", "unreadable", "capture-limit"])
      .optional(),
    patch: z.string().max(1_048_576),
    patchTruncated: z.boolean(),
  })
  .strict();

/** v1 工具变更记录；兼容原有 edit/write，行数按实际操作累计。 */
export const responseFileOperationsDataSchema = responseFileChangesSummarySchema
  .extend({
    version: z.literal(1),
    operations: z.array(responseFileOperationSchema).min(1).max(500),
  })
  .strict();

/** 回复文件摘要只接受归属明确的 v1 工具变更记录。 */
export const responseFileChangesDataSchema = responseFileOperationsDataSchema;

export type ResponseFileChange = z.infer<typeof responseFileChangeSchema>;
export type ResponseFileOperation = z.infer<typeof responseFileOperationSchema>;
export type ResponseFileOperationsData = z.infer<typeof responseFileOperationsDataSchema>;
export type ResponseFileChangesData = z.infer<typeof responseFileChangesDataSchema>;

/** Read-only Git summary for one registered project. */
export const projectChangesSchema = z
  .object({
    isGitRepository: z.boolean(),
    hasHead: z.boolean(),
    branch: z.string().min(1).max(4_096).nullable(),
    remotes: z.array(z.string().min(1).max(256)).max(100),
    upstream: z.string().min(1).max(4_096).nullable(),
    upstreamRemote: z.string().min(1).max(256).nullable(),
    ahead: z.number().int().nonnegative().nullable(),
    behind: z.number().int().nonnegative().nullable(),
    hasStagedChanges: z.boolean(),
    hasUnstagedChanges: z.boolean(),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    files: z.array(projectChangeSchema).max(10_000),
  })
  .strict();

export type ProjectChanges = z.infer<typeof projectChangesSchema>;

/** Response body containing the current uncommitted project changes. */
export const getProjectChangesResponseSchema = z
  .object({
    changes: projectChangesSchema,
  })
  .strict();

/** Query selecting one changed file for diff rendering. */
export const getProjectFileDiffQuerySchema = z
  .object({
    path: projectChangePathSchema,
  })
  .strict();

export type GetProjectFileDiffQuery = z.infer<typeof getProjectFileDiffQuerySchema>;

/** Read-only unified diff for one changed project file. */
export const projectFileDiffSchema = z
  .object({
    path: projectChangePathSchema,
    patch: z.string().max(8 * 1_024 * 1_024),
    binary: z.boolean(),
  })
  .strict();

export type ProjectFileDiff = z.infer<typeof projectFileDiffSchema>;

/** Response body containing one changed file's unified diff. */
export const getProjectFileDiffResponseSchema = z
  .object({
    diff: projectFileDiffSchema,
  })
  .strict();

/** Request body for creating one commit from the current project changes. */
export const commitProjectChangesRequestSchema = z
  .object({
    message: z
      .string()
      .max(10_000)
      .refine((value) => !value.includes("\0"))
      .refine((value) => value.trim().length > 0),
    includeUnstaged: z.boolean(),
  })
  .strict();

export type CommitProjectChangesRequest = z.infer<typeof commitProjectChangesRequestSchema>;

/** Commit identity returned after a successful local Git commit. */
export const projectCommitSchema = z
  .object({
    hash: z.string().regex(/^[0-9a-f]{40,64}$/),
    shortHash: z.string().regex(/^[0-9a-f]{7,64}$/),
    branch: z.string().min(1).max(4_096).nullable(),
    message: z.string().min(1).max(10_000),
  })
  .strict();

export type ProjectCommit = z.infer<typeof projectCommitSchema>;

/** Response returned after a project commit and status refresh. */
export const commitProjectChangesResponseSchema = z
  .object({
    commit: projectCommitSchema,
    changes: projectChangesSchema,
  })
  .strict();

export type CommitProjectChangesResponse = z.infer<typeof commitProjectChangesResponseSchema>;

/** Request body for pushing through an existing upstream or selected remote. */
export const pushProjectChangesRequestSchema = z
  .object({
    remote: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => !value.includes("\0") && !value.includes("\n"))
      .nullable(),
  })
  .strict();

export type PushProjectChangesRequest = z.infer<typeof pushProjectChangesRequestSchema>;

/** Push destination returned after a successful Git push. */
export const projectPushSchema = z
  .object({
    branch: z.string().min(1).max(4_096),
    remote: z.string().min(1).max(256),
    upstream: z.string().min(1).max(4_096),
  })
  .strict();

export type ProjectPush = z.infer<typeof projectPushSchema>;

/** Response returned after a project push and status refresh. */
export const pushProjectChangesResponseSchema = z
  .object({
    push: projectPushSchema,
    changes: projectChangesSchema,
  })
  .strict();

export type PushProjectChangesResponse = z.infer<typeof pushProjectChangesResponseSchema>;

/** Request body for generating a model-crafted commit message from project changes. */
export const generateCommitMessageRequestSchema = z
  .object({
    includeUnstaged: z.boolean(),
  })
  .strict();

export type GenerateCommitMessageRequest = z.infer<typeof generateCommitMessageRequestSchema>;

/** Safe diagnostics returned when a model cannot produce a valid commit message. */
export const commitMessageGenerationFailureSchema = z
  .object({
    message: z.null(),
    failureReason: z.enum([
      "stream-aborted",
      "stream-error",
      "empty-output",
      "incomplete-output",
      "output-truncated",
      "output-too-long",
      "header-too-long",
      "invalid-header",
      "invalid-body",
    ]),
    outputLength: z.number().int().nonnegative(),
    outputLines: z.number().int().nonnegative(),
    providerStatusCode: z.number().int().min(100).max(599).optional(),
    providerErrorCode: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/u)
      .optional(),
    providerErrorParameter: z
      .string()
      .regex(/^[a-zA-Z][a-zA-Z0-9_.[\]]{0,127}$/u)
      .optional(),
  })
  .strict();

/** Generated message or bounded, provider-safe details explaining why generation failed. */
export const generateCommitMessageResponseSchema = z.union([
  z.object({ message: z.string().min(1).max(10_000), failureReason: z.null() }).strict(),
  commitMessageGenerationFailureSchema,
]);

export type GenerateCommitMessageResponse = z.infer<typeof generateCommitMessageResponseSchema>;
