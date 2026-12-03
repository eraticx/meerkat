import { z } from "zod";

import { piThinkingLevelSchema } from "./pi-wire-common.js";
import {
  piAgentMessageSchema,
  piAssistantMessageSchema,
  piJsonValueSchema,
  piToolCallContentSchema,
  piToolResultMessageSchema,
  piUsageSchema,
} from "./pi-wire-messages.js";
import { piSessionEntrySchema } from "./pi-wire-sessions.js";

const assistantDeltaSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start") }).strict(),
  z
    .object({ type: z.literal("text_start"), contentIndex: z.number().int().nonnegative() })
    .strict(),
  z
    .object({
      type: z.literal("text_delta"),
      contentIndex: z.number().int().nonnegative(),
      delta: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("text_end"),
      contentIndex: z.number().int().nonnegative(),
      content: z.string(),
    })
    .strict(),
  z
    .object({ type: z.literal("thinking_start"), contentIndex: z.number().int().nonnegative() })
    .strict(),
  z
    .object({
      type: z.literal("thinking_delta"),
      contentIndex: z.number().int().nonnegative(),
      delta: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("thinking_end"),
      contentIndex: z.number().int().nonnegative(),
      content: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("toolcall_start"),
      contentIndex: z.number().int().nonnegative(),
      id: z.string(),
      toolName: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("toolcall_delta"),
      contentIndex: z.number().int().nonnegative(),
      delta: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("toolcall_end"),
      contentIndex: z.number().int().nonnegative(),
      toolCall: piToolCallContentSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("done"),
      reason: z.enum(["stop", "length", "toolUse", "deferred"]),
      message: piAssistantMessageSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("error"),
      reason: z.enum(["aborted", "error"]),
      error: piAssistantMessageSchema,
    })
    .strict(),
]);

const compactionResultSchema = z
  .object({
    summary: z.string(),
    firstKeptEntryId: z.string(),
    tokensBefore: z.number(),
    estimatedTokensAfter: z.number(),
    usage: piUsageSchema.optional(),
    details: piJsonValueSchema.optional(),
  })
  .strict();

/** Pi 1.2 JSON/RPC events preserve cancellation, execution timing and nested parent identity. */
export const piAgentSessionEventSchema = z.union([
  z.object({ type: z.literal("agent_start") }).strict(),
  z.object({ type: z.literal("turn_start") }).strict(),
  z.object({ type: z.literal("agent_settled"), aborted: z.boolean() }).strict(),
  z.object({ type: z.literal("summarization_retry_finished") }).strict(),
  z
    .object({
      type: z.literal("agent_end"),
      messages: z.array(piAgentMessageSchema),
      willRetry: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("turn_end"),
      message: piAgentMessageSchema,
      toolResults: z.array(piToolResultMessageSchema),
    })
    .strict(),
  z.object({ type: z.literal("message_start"), message: piAgentMessageSchema }).strict(),
  z.object({ type: z.literal("message_end"), message: piAgentMessageSchema }).strict(),
  z
    .object({
      type: z.literal("message_update"),
      usage: piUsageSchema,
      assistantMessageEvent: assistantDeltaSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("tool_execution_start"),
      parentToolCallId: z.string().optional(),
      toolCallId: z.string(),
      toolName: z.string(),
      args: piJsonValueSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("tool_execution_update"),
      parentToolCallId: z.string().optional(),
      toolCallId: z.string(),
      toolName: z.string(),
      args: piJsonValueSchema,
      partialResult: piJsonValueSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("tool_execution_end"),
      parentToolCallId: z.string().optional(),
      toolCallId: z.string(),
      toolName: z.string(),
      result: piJsonValueSchema,
      isError: z.boolean(),
      durationMs: z.number().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("queue_update"),
      steering: z.array(z.string()).readonly(),
      followUp: z.array(z.string()).readonly(),
    })
    .strict(),
  z
    .object({
      type: z.literal("compaction_start"),
      reason: z.enum(["manual", "threshold", "overflow"]),
    })
    .strict(),
  z.object({ type: z.literal("entry_appended"), entry: piSessionEntrySchema }).strict(),
  z.object({ type: z.literal("session_info_changed"), name: z.string().optional() }).strict(),
  z
    .object({
      type: z.literal("thinking_level_changed"),
      level: piThinkingLevelSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("compaction_end"),
      reason: z.enum(["manual", "threshold", "overflow"]),
      result: compactionResultSchema.optional(),
      aborted: z.boolean(),
      willRetry: z.boolean(),
      errorMessage: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("auto_retry_start"),
      attempt: z.number().int(),
      maxAttempts: z.number().int(),
      delayMs: z.number(),
      errorMessage: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("auto_retry_end"),
      success: z.boolean(),
      attempt: z.number().int(),
      finalError: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("summarization_retry_scheduled"),
      attempt: z.number().int(),
      maxAttempts: z.number().int(),
      delayMs: z.number(),
      errorMessage: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("summarization_retry_attempt_start"),
      source: z.literal("branchSummary"),
    })
    .strict(),
  z
    .object({
      type: z.literal("summarization_retry_attempt_start"),
      source: z.literal("compaction"),
      reason: z.enum(["manual", "threshold", "overflow"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("bash_execution_update"),
      id: z.string().optional(),
      delta: z.string(),
    })
    .strict(),
]);

export type PiAgentSessionEvent = z.infer<typeof piAgentSessionEventSchema>;
