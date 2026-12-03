import { z } from "zod";

import {
  piAgentMessageSchema,
  piAssistantMessageSchema,
  piImageContentSchema,
  piJsonValueSchema,
  piTextContentSchema,
  piSystemMessageSchema,
  piUserMessageSchema,
  piUsageSchema,
} from "./pi-wire-messages.js";

const sessionEntryBase = {
  id: z.string().min(1),
  parentId: z.string().nullable(),
  timestamp: z.string(),
};

export const piSessionHeaderSchema = z
  .object({
    type: z.literal("session"),
    version: z.number().optional(),
    id: z.string().min(1),
    timestamp: z.string(),
    cwd: z.string(),
    parentSession: z.string().optional(),
  })
  .strict();

/** Append-only Pi records, including context edits and usage notices that leave raw history intact. */
export const piSessionEntrySchema = z.discriminatedUnion("type", [
  z
    .object({ type: z.literal("message"), ...sessionEntryBase, message: piAgentMessageSchema })
    .strict(),
  z
    .object({
      type: z.literal("thinking_level_change"),
      ...sessionEntryBase,
      thinkingLevel: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("model_change"),
      ...sessionEntryBase,
      provider: z.string(),
      modelId: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("usage"),
      ...sessionEntryBase,
      kind: z.string(),
      provider: z.string(),
      model: z.string(),
      usage: piUsageSchema,
      note: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("compaction"),
      ...sessionEntryBase,
      summary: z.string(),
      firstKeptEntryId: z.string(),
      tokensBefore: z.number(),
      details: piJsonValueSchema.optional(),
      usage: piUsageSchema.optional(),
      fromHook: z.boolean().optional(),
      systemMessage: piSystemMessageSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("branch_summary"),
      ...sessionEntryBase,
      fromId: z.string(),
      summary: z.string(),
      details: piJsonValueSchema.optional(),
      usage: piUsageSchema.optional(),
      fromHook: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("custom"),
      ...sessionEntryBase,
      customType: z.string(),
      data: piJsonValueSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("custom_message"),
      ...sessionEntryBase,
      customType: z.string(),
      content: z.union([z.string(), z.array(z.union([piTextContentSchema, piImageContentSchema]))]),
      details: piJsonValueSchema.optional(),
      display: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("context_edit"),
      ...sessionEntryBase,
      targetId: z.string(),
      replacement: z
        .object({
          content: z.union([
            piUserMessageSchema.shape.content,
            piAssistantMessageSchema.shape.content,
          ]),
        })
        .strict()
        .nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("label"),
      ...sessionEntryBase,
      targetId: z.string(),
      label: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("session_info"),
      ...sessionEntryBase,
      name: z.string().optional(),
    })
    .strict(),
]);

export interface PiSessionTreeNodeWire {
  entry: PiSessionEntry;
  children: PiSessionTreeNodeWire[];
  label?: string | undefined;
  labelTimestamp?: string | undefined;
}

export const piSessionTreeNodeSchema: z.ZodType<PiSessionTreeNodeWire> = z.lazy(() =>
  z
    .object({
      entry: piSessionEntrySchema,
      children: z.array(piSessionTreeNodeSchema),
      label: z.string().optional(),
      labelTimestamp: z.string().optional(),
    })
    .strict(),
);

export type PiSessionHeader = z.infer<typeof piSessionHeaderSchema>;
export type PiSessionEntry = z.infer<typeof piSessionEntrySchema>;
export type PiSessionTreeNode = z.infer<typeof piSessionTreeNodeSchema>;
