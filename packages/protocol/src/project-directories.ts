import { z } from "zod";

import { getProjectFilePreviewQuerySchema, projectFileSchema } from "./projects.js";

const directoryPathSchema = z
  .union([z.literal(""), getProjectFilePreviewQuerySchema.shape.path])
  .refine(
    (path) => !path.split(/[\\/]/).some((part) => part === ".." || part.toLowerCase() === ".git"),
  );

/** One direct-directory page; empty paths select the primary root, absolute paths select attached roots. */
export const listProjectDirectoryQuerySchema = z
  .object({
    path: directoryPathSchema.default(""),
    offset: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();

export type ListProjectDirectoryQuery = z.infer<typeof listProjectDirectoryQuerySchema>;

/** Bounded directory listing, with a root-bounded parent and an explicit continuation offset. */
export const projectDirectoryPageSchema = z
  .object({
    path: directoryPathSchema,
    parentPath: directoryPathSchema.nullable(),
    entries: z.array(projectFileSchema).max(200),
    nextOffset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  })
  .strict();

export type ProjectDirectoryPage = z.infer<typeof projectDirectoryPageSchema>;

/** Response from the read-only project directory endpoint. */
export const listProjectDirectoryResponseSchema = z
  .object({ directory: projectDirectoryPageSchema })
  .strict();
