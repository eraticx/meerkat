import { z } from "zod";

import { piThinkingLevelSchema } from "./pi-wire-common.js";

/** JSON-compatible values accepted at the Pi wire boundary. */
export const piJsonValueSchema = z.json();

export const piTextContentSchema = z
  .object({
    type: z.literal("text"),
    text: z.string(),
    textSignature: z.string().optional(),
  })
  .strict();

const thinkingContentSchema = z
  .object({
    type: z.literal("thinking"),
    thinking: z.string(),
    thinkingSignature: z.string().optional(),
    redacted: z.boolean().optional(),
  })
  .strict();

export const piImageContentSchema = z
  .object({
    type: z.literal("image"),
    data: z.string(),
    mimeType: z.string().min(1),
  })
  .strict();

const toolDeclarationSchema = z
  .object({
    name: z.string(),
    description: z.string(),
    parameters: z.record(z.string(), piJsonValueSchema),
    constrainedSampling: z
      .union([
        z.literal(false),
        z
          .object({ type: z.literal("json_schema"), strict: z.enum(["prefer", "require"]) })
          .strict(),
        z
          .object({
            type: z.literal("grammar"),
            variants: z
              .object({ openai_lark: z.string().optional(), openai_regex: z.string().optional() })
              .strict(),
          })
          .strict(),
      ])
      .optional(),
  })
  .strict();

/** Transcript instructions and tool updates persisted by Pi alongside conversation messages. */
export const piSystemMessageSchema = z
  .object({
    role: z.literal("system"),
    content: z.union([z.string(), z.array(piTextContentSchema)]),
    sections: z.record(z.string(), z.string().nullable()).optional(),
    toolsAdded: z.array(toolDeclarationSchema).optional(),
    toolsRemoved: z.array(z.object({ name: z.string() }).strict()).optional(),
    timestamp: z.number(),
  })
  .strict();

export const piToolCallContentSchema = z
  .object({
    type: z.literal("toolCall"),
    id: z.string().min(1),
    name: z.string().min(1),
    arguments: z.record(z.string(), piJsonValueSchema),
    thoughtSignature: z.string().optional(),
    namespace: z.string().optional(),
    // Pi preserves malformed argument diagnostics while replacing arguments with an empty object.
    argumentsError: z.string().optional(),
  })
  .strict();

export const piUsageSchema = z
  .object({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    cacheRead: z.number().nonnegative(),
    cacheWrite: z.number().nonnegative(),
    cacheWrite1h: z.number().nonnegative().optional(),
    reasoning: z.number().nonnegative().optional(),
    imageOutput: z.number().nonnegative().optional(),
    totalTokens: z.number().nonnegative(),
    cost: z
      .object({
        input: z.number().nonnegative(),
        output: z.number().nonnegative(),
        cacheRead: z.number().nonnegative(),
        cacheWrite: z.number().nonnegative(),
        total: z.number().nonnegative(),
        // Absence means the total is a catalog estimate, preserving legacy usage records.
        totalFromProvider: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();

const deferredHandleSchema = z
  .object({
    provider: z.string(),
    modelId: z.string(),
    api: z.string(),
    id: z.string(),
    expiresAt: z.number().optional(),
    pollAfterMs: z.number().optional(),
    data: piJsonValueSchema.optional(),
  })
  .strict();

const diagnosticErrorSchema = z
  .object({
    name: z.string().optional(),
    message: z.string(),
    stack: z.string().optional(),
    code: z.union([z.string(), z.number()]).optional(),
  })
  .strict();

const assistantDiagnosticSchema = z
  .object({
    type: z.string(),
    timestamp: z.number(),
    error: diagnosticErrorSchema.optional(),
    details: z.record(z.string(), piJsonValueSchema).optional(),
  })
  .strict();

export const piUserMessageSchema = z
  .object({
    role: z.literal("user"),
    content: z.union([z.string(), z.array(z.union([piTextContentSchema, piImageContentSchema]))]),
    timestamp: z.number(),
  })
  .strict();

/** Pi assistant output with requested thinking level, diagnostics, usage and optional duration. */
export const piAssistantMessageSchema = z
  .object({
    role: z.literal("assistant"),
    content: z.array(
      z.union([piTextContentSchema, thinkingContentSchema, piToolCallContentSchema]),
    ),
    api: z.string(),
    provider: z.string(),
    model: z.string(),
    responseModel: z.string().optional(),
    responseId: z.string().optional(),
    providerThinkingLevel: z.string().optional(),
    thinkingLevel: piThinkingLevelSchema.optional(),
    diagnostics: z.array(assistantDiagnosticSchema).optional(),
    usage: piUsageSchema,
    stopReason: z.enum(["pending", "stop", "length", "toolUse", "error", "aborted", "deferred"]),
    deferred: deferredHandleSchema.optional(),
    errorMessage: z.string().optional(),
    rawStopReason: z.string().optional(),
    endTurn: z.boolean().optional(),
    timestamp: z.number(),
    durationMs: z.number().nonnegative().optional(),
  })
  .strict();

/** Finalized Pi tool output with JSON-safe details, nested calls and optional execution duration. */
export const piToolResultMessageSchema = z
  .object({
    role: z.literal("toolResult"),
    toolCallId: z.string().min(1),
    toolName: z.string().min(1),
    content: z.array(z.union([piTextContentSchema, piImageContentSchema])),
    details: piJsonValueSchema.optional(),
    usage: piUsageSchema.optional(),
    nestedCalls: z
      .object({
        calls: z.array(
          z
            .object({
              id: z.string(),
              name: z.string(),
              arguments: z.record(z.string(), piJsonValueSchema).optional(),
              argumentsBytes: z.number().optional(),
              status: z.enum(["ok", "error", "unfinished"]),
              durationMs: z.number().optional(),
              error: z.string().optional(),
            })
            .strict(),
        ),
        complete: z.boolean(),
      })
      .strict()
      .optional(),
    isError: z.boolean(),
    timestamp: z.number(),
    durationMs: z.number().nonnegative().optional(),
  })
  .strict();

const piCustomMessageSchema = z
  .object({
    role: z.literal("custom"),
    customType: z.string(),
    content: z.union([z.string(), z.array(z.union([piTextContentSchema, piImageContentSchema]))]),
    display: z.boolean(),
    details: piJsonValueSchema.optional(),
    timestamp: z.number(),
  })
  .strict();

const piBashExecutionMessageSchema = z
  .object({
    role: z.literal("bashExecution"),
    command: z.string(),
    output: z.string(),
    exitCode: z.number().optional(),
    cancelled: z.boolean(),
    truncated: z.boolean(),
    fullOutputPath: z.string().optional(),
    fullOutputError: z.string().optional(),
    timestamp: z.number(),
    excludeFromContext: z.boolean().optional(),
  })
  .strict();

const piBranchSummaryMessageSchema = z
  .object({
    role: z.literal("branchSummary"),
    summary: z.string(),
    fromId: z.string().nullable(),
    timestamp: z.number(),
  })
  .strict();

const piCompactionSummaryMessageSchema = z
  .object({
    role: z.literal("compactionSummary"),
    summary: z.string(),
    tokensBefore: z.number(),
    timestamp: z.number(),
  })
  .strict();

/** Closed Pi message union, including transcript-only system instruction and tool updates. */
export const piAgentMessageSchema = z.discriminatedUnion("role", [
  piSystemMessageSchema,
  piUserMessageSchema,
  piAssistantMessageSchema,
  piToolResultMessageSchema,
  piCustomMessageSchema,
  piBashExecutionMessageSchema,
  piBranchSummaryMessageSchema,
  piCompactionSummaryMessageSchema,
]);

export type PiUsage = z.infer<typeof piUsageSchema>;
export type PiAgentMessage = z.infer<typeof piAgentMessageSchema>;
export type PiAssistantMessage = z.infer<typeof piAssistantMessageSchema>;
export type PiToolResultMessage = z.infer<typeof piToolResultMessageSchema>;
