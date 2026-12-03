import { z } from "zod";

import { mcpServerIdSchema } from "./mcp-servers.js";
import { worktreePathSchema } from "./worktrees.js";
import { compactUuidSchema } from "./uuid.js";

/** Portable Skill identifier shared by directory discovery and slash invocation. */
export const skillNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, {
    message: "Skill names must use lowercase letters, digits and hyphens",
  });

const slashCommandBaseShape = {
  name: z.string().min(1).max(100),
  description: z.string().min(1).max(1_000),
  invocation: z.string().startsWith("/").max(256),
};

/** One executable entry displayed by the chat composer slash menu. */
export const slashCommandItemSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...slashCommandBaseShape,
      kind: z.literal("internal"),
      id: z.enum(["new", "compact", "plan"]),
    })
    .strict(),
  z
    .object({
      ...slashCommandBaseShape,
      kind: z.literal("mcp"),
      id: mcpServerIdSchema,
      transport: z.enum(["stdio", "streamable-http"]),
    })
    .strict(),
  z
    .object({
      ...slashCommandBaseShape,
      kind: z.literal("skill"),
      id: skillNameSchema,
      source: z.enum(["global", "project"]),
    })
    .strict(),
]);

export type SlashCommandItem = z.infer<typeof slashCommandItemSchema>;

/** Optional project scope used while discovering project-local Skills. */
export const listSlashCommandsQuerySchema = z
  .object({ projectId: compactUuidSchema.optional(), worktreePath: worktreePathSchema.optional() })
  .strict();

export type ListSlashCommandsQuery = z.infer<typeof listSlashCommandsQuerySchema>;

/** Complete slash command catalog for the active chat workspace. */
export const listSlashCommandsResponseSchema = z
  .object({ commands: z.array(slashCommandItemSchema) })
  .strict();

export type ListSlashCommandsResponse = z.infer<typeof listSlashCommandsResponseSchema>;
