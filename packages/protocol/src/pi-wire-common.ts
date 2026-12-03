import { z } from "zod";

/** Pi thinking levels shared by Session commands and live events. */
export const piThinkingLevelSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
