import { z } from "zod";

import { compactUuidSchema } from "./uuid.js";
import { worktreePathSchema } from "./worktrees.js";

const projectFilePathSchema = z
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

/** Project work type; `work` binds an existing directory, `video` owns a new creation directory. */
export const projectTypeSchema = z.enum(["work", "video"]);

export type ProjectType = z.infer<typeof projectTypeSchema>;

/** Default frame aspect ratio stored with a video project. */
export const videoAspectRatioSchema = z.enum(["16:9", "9:16", "1:1"]);

export type VideoAspectRatio = z.infer<typeof videoAspectRatioSchema>;

/** Stable visual tone preset ID; labels belong to the client. */
export const videoStylePresetSchema = z.enum(["cinematic"]);

export type VideoStylePreset = z.infer<typeof videoStylePresetSchema>;

/** Creation defaults saved with a video project; saving them never triggers generation. */
export const videoProjectConfigSchema = z
  .object({
    aspectRatio: videoAspectRatioSchema,
    stylePreset: videoStylePresetSchema,
  })
  .strict();

export type VideoProjectConfig = z.infer<typeof videoProjectConfigSchema>;

/** Defaults preselected by the video project form. */
export const DEFAULT_VIDEO_PROJECT_CONFIG: VideoProjectConfig = {
  aspectRatio: "16:9",
  stylePreset: "cinematic",
};

/** Maximum project name length, counted in Unicode code points after trimming. */
export const PROJECT_NAME_MAX_LENGTH = 30;

/** Characters rejected because the video project name becomes one directory name. */
export const VIDEO_PROJECT_NAME_FORBIDDEN_PATTERN = /[\\/:*?"<>|\p{Cc}]/u;

/**
 * Counts a project name the same way on Desktop and Backend.
 *
 * @param name - Raw user input.
 * @returns Unicode code point count after trimming surrounding whitespace.
 */
export function projectNameLength(name: string): number {
  return Array.from(name.trim()).length;
}

/** Trimmed display name shared by project creation and editing. */
export const projectNameSchema = z
  .string()
  .trim()
  .min(1)
  .refine((name) => projectNameLength(name) <= PROJECT_NAME_MAX_LENGTH);

/** Trimmed display name that is also safe as a single directory component. */
export const videoProjectNameSchema = projectNameSchema
  .refine((name) => name !== "." && name !== "..")
  .refine((name) => !VIDEO_PROJECT_NAME_FORBIDDEN_PATTERN.test(name));

/**
 * One registered project root available to workspace-scoped model tools.
 *
 * Records written before project types existed are read as `work`. Video projects must carry
 * `videoConfig`; work projects must not.
 */
export const projectSchema = z
  .object({
    id: compactUuidSchema,
    name: z.string().min(1),
    /** Primary directory used by default for commands, relative paths and Git. */
    rootPath: z.string().min(1),
    /** Extra user-selected roots; omitted when the project has only its primary directory. */
    additionalRootPaths: z.array(worktreePathSchema).max(19).optional(),
    createdAt: z.iso.datetime(),
    /** 在项目列表内优先展示，取消时恢复手动顺序。 */
    pinned: z.boolean(),
    archived: z.boolean(),
    type: projectTypeSchema,
    videoConfig: videoProjectConfigSchema.optional(),
  })
  .strict()
  .superRefine((project, context) => {
    const roots = [project.rootPath, ...(project.additionalRootPaths ?? [])];
    if (new Set(roots).size !== roots.length || (project.type === "video" && roots.length > 1)) {
      context.addIssue({
        code: "custom",
        path: ["additionalRootPaths"],
        message: "Project roots must be unique; video projects have one root",
      });
    }
    if ((project.type === "video") !== (project.videoConfig !== undefined)) {
      context.addIssue({
        code: "custom",
        path: ["videoConfig"],
        message: "videoConfig is required for video projects and forbidden otherwise",
      });
    }
  });

export type Project = z.infer<typeof projectSchema>;

/** Current filesystem and Git context for one registered project. */
export const projectContextSchema = z
  .object({
    rootPath: z.string().min(1),
    available: z.boolean(),
    gitBranch: z.string().min(1).max(4_096).nullable(),
  })
  .strict();

export type ProjectContext = z.infer<typeof projectContextSchema>;

/** Search result kind offered by the project path mention picker. */
export const projectFileKindSchema = z.enum(["file", "directory"]);

export type ProjectFileKind = z.infer<typeof projectFileKindSchema>;

/** One file or directory reference; attached roots use absolute paths to avoid name collisions. */
export const projectFileSchema = z
  .object({
    path: z.union([projectFilePathSchema, worktreePathSchema]),
    kind: projectFileKindSchema,
  })
  .strict();

export type ProjectFile = z.infer<typeof projectFileSchema>;

/** Query parameters accepted by project file search. */
export const searchProjectFilesQuerySchema = z
  .object({
    query: z.string().max(256),
  })
  .strict();

export type SearchProjectFilesQuery = z.infer<typeof searchProjectFilesQuerySchema>;

/** Query selecting one project file for read-only preview. */
export const getProjectFilePreviewQuerySchema = z
  .object({
    path: z.union([projectFilePathSchema, worktreePathSchema]),
  })
  .strict();

export type GetProjectFilePreviewQuery = z.infer<typeof getProjectFilePreviewQuerySchema>;

/** Bounded current working-tree content returned for file preview. */
export const projectFilePreviewSchema = z
  .object({
    path: z.union([projectFilePathSchema, worktreePathSchema]),
    content: z.string().max(2 * 1_024 * 1_024),
  })
  .strict();

export type ProjectFilePreview = z.infer<typeof projectFilePreviewSchema>;

/** Ranked project files and directories returned for one mention query. */
export const searchProjectFilesResponseSchema = z
  .object({
    files: z.array(projectFileSchema).max(20),
  })
  .strict();

/** Response body containing one current project file preview. */
export const getProjectFilePreviewResponseSchema = z
  .object({
    file: projectFilePreviewSchema,
  })
  .strict();

/** Response body containing the current context of one registered project. */
export const getProjectContextResponseSchema = z
  .object({
    context: projectContextSchema,
  })
  .strict();

/** Response body containing registered local project roots in user-defined order. */
export const listProjectsResponseSchema = z
  .object({
    projects: z.array(projectSchema),
  })
  .strict();

/** Request body that replaces the complete user-defined project order. */
export const reorderProjectsRequestSchema = z
  .object({
    projectIds: z
      .array(compactUuidSchema)
      .max(10_000)
      .refine((ids) => new Set(ids).size === ids.length, "Project IDs must be unique."),
  })
  .strict();

export type ReorderProjectsRequest = z.infer<typeof reorderProjectsRequestSchema>;

const existingDirectoryPathSchema = z.string().trim().min(1).max(4_096);

/** Registers existing directories; omitting `name` uses the primary directory name for legacy clients. */
export const createWorkProjectRequestSchema = z
  .object({
    type: z.literal("work").default("work"),
    name: projectNameSchema.optional(),
    rootPath: existingDirectoryPathSchema,
    additionalRootPaths: z.array(existingDirectoryPathSchema).max(19).optional(),
  })
  .strict();

/**
 * Creates a new video project directory named after the project.
 *
 * `parentPath` must be an existing absolute directory; omission uses the Backend environment default.
 */
export const createVideoProjectRequestSchema = z
  .object({
    type: z.literal("video"),
    name: videoProjectNameSchema,
    parentPath: worktreePathSchema.optional(),
    videoConfig: videoProjectConfigSchema,
  })
  .strict();

/** Request body for registering a work project or creating a video project. */
export const createProjectRequestSchema = z.union([
  createVideoProjectRequestSchema,
  createWorkProjectRequestSchema,
]);

export type CreateProjectRequest = z.input<typeof createProjectRequestSchema>;
export type CreateVideoProjectRequest = z.infer<typeof createVideoProjectRequestSchema>;

/** Environment-specific defaults used to prefill the create-project form. */
export const projectCreationOptionsSchema = z
  .object({
    video: z.object({ defaultParentPath: worktreePathSchema }).strict(),
  })
  .strict();

export type ProjectCreationOptions = z.infer<typeof projectCreationOptionsSchema>;

/** Response body containing create-project form defaults. */
export const getProjectCreationOptionsResponseSchema = z
  .object({ options: projectCreationOptionsSchema })
  .strict();

/** Updates the display name or project directories; omitted fields preserve their current values. */
export const updateProjectRequestSchema = z
  .object({
    name: projectNameSchema.optional(),
    rootPath: existingDirectoryPathSchema.optional(),
    additionalRootPaths: z.array(existingDirectoryPathSchema).max(19).optional(),
  })
  .strict()
  .refine(
    ({ name, rootPath, additionalRootPaths }) =>
      name !== undefined || rootPath !== undefined || additionalRootPaths !== undefined,
    "At least one project field must be provided.",
  );

/** Request body for changing a project's navigation visibility. */
export const archiveProjectRequestSchema = z.object({ archived: z.boolean() }).strict();
export const archiveProjectResponseSchema = z.object({ project: projectSchema }).strict();

/** 更新项目置顶状态，保留原有手动顺序。 */
export const pinProjectRequestSchema = z.object({ pinned: z.boolean() }).strict();
/** 返回已持久化置顶状态的完整项目。 */
export const pinProjectResponseSchema = z.object({ project: projectSchema }).strict();

export type UpdateProjectRequest = z.infer<typeof updateProjectRequestSchema>;

/** Response body returned after a local project is registered. */
export const createProjectResponseSchema = z
  .object({
    project: projectSchema,
  })
  .strict();

/** Response body returned after updating a project's display name or directories. */
export const updateProjectResponseSchema = createProjectResponseSchema;
