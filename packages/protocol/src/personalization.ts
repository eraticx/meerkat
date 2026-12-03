import { z } from "zod";

/** Maximum UTF-8 size accepted for the environment-wide AGENTS.md content. */
export const MAX_PERSONALIZATION_CONTENT_BYTES = 32 * 1024;

/** Editable environment-wide system instructions stored in AGENTS.md. */
export const personalizationSettingsSchema = z
  .object({ content: z.string().max(MAX_PERSONALIZATION_CONTENT_BYTES) })
  .strict();

export type PersonalizationSettings = z.infer<typeof personalizationSettingsSchema>;

/** Request body for replacing the complete environment-wide AGENTS.md content. */
export const updatePersonalizationSettingsRequestSchema = personalizationSettingsSchema;

export type UpdatePersonalizationSettingsRequest = z.infer<
  typeof updatePersonalizationSettingsRequestSchema
>;
