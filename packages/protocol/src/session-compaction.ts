import { z } from "zod";

/** Global automatic-compaction trigger percentage accepted by Meerkat settings. */
export const DEFAULT_SESSION_COMPACTION_TRIGGER_PERCENT = 80;
export const MIN_SESSION_COMPACTION_TRIGGER_PERCENT = 50;
export const MAX_SESSION_COMPACTION_TRIGGER_PERCENT = 95;

export const sessionCompactionSettingsSchema = z
  .object({
    triggerPercent: z
      .number()
      .int()
      .min(MIN_SESSION_COMPACTION_TRIGGER_PERCENT)
      .max(MAX_SESSION_COMPACTION_TRIGGER_PERCENT),
  })
  .strict();

export type SessionCompactionSettings = z.infer<typeof sessionCompactionSettingsSchema>;

/** Complete replacement request for the global automatic-compaction preference. */
export const updateSessionCompactionSettingsRequestSchema = sessionCompactionSettingsSchema;

export type UpdateSessionCompactionSettingsRequest = z.infer<
  typeof updateSessionCompactionSettingsRequestSchema
>;
