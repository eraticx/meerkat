import { streamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { getSupportedThinkingLevels, type Model } from "@earendil-works/pi-ai";

import { resolvePiThinking } from "./pi-thinking.js";

import { anthropicParameterSchema, mergeParameterSchema } from "./parameter-schema.js";
import type { ModelParameterOverride, ProviderChatModelCard } from "./types.js";

const anthropicCardValues = [
  ["claude-haiku-4-5", "Claude Haiku 4.5", 200_000, 65_536],
  ["claude-opus-4-5", "Claude Opus 4.5", 200_000, 65_536],
  ["claude-opus-4-6", "Claude Opus 4.6", 1_000_000, 131_072],
  ["claude-opus-4-7", "Claude Opus 4.7", 1_000_000, 128_000],
  ["claude-opus-4-8", "Claude Opus 4.8", 1_000_000, 128_000],
  ["claude-sonnet-4-5", "Claude Sonnet 4.5", 200_000, 65_536],
  ["claude-sonnet-4-6", "Claude Sonnet 4.6", 1_000_000, 65_536],
] as const;

/** Anthropic cards mirrored from the existing Meerkat model catalog. */
export const anthropicChatModelCards: readonly ProviderChatModelCard[] = anthropicCardValues.map(
  ([name, label, contextSize, outputSize]) => {
    const parameterOverrides: Readonly<Record<string, ModelParameterOverride>> = {
      maxOutputTokens: { maximum: outputSize },
    };
    const model = createAnthropicChatModel({ modelId: name }).model;
    return {
      id: name,
      name,
      label,
      status: "active",
      inputTypes: [
        "text/plain",
        "application/x-thinking",
        "image/jpeg",
        "image/png",
        "image/gif",
        "image/webp",
      ],
      outputTypes: ["text/plain", "application/x-thinking"],
      contextSize,
      outputSize,
      capabilities: ["vision", ...(model.reasoning ? ["reasoning" as const] : []), "tools"],
      thinkingLevels: getSupportedThinkingLevels(model),
      parameterSchema: mergeParameterSchema(anthropicParameterSchema, parameterOverrides),
      parameterOverrides,
    };
  },
);

/** Creates a Pi Anthropic Messages model and its stream implementation. */
export function createAnthropicChatModel(options: {
  modelId: string;
  baseURL?: string;
  contextLength?: number;
  maxOutputTokens?: number;
}): { model: Model<"anthropic-messages">; stream: typeof streamSimple } {
  const model: Model<"anthropic-messages"> = {
    id: options.modelId,
    name: options.modelId,
    api: "anthropic-messages",
    provider: "anthropic",
    baseUrl: options.baseURL ?? "https://api.anthropic.com",
    ...resolvePiThinking("anthropic-messages", options.modelId, { provider: "anthropic" }),
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: options.contextLength ?? 200_000,
    maxTokens: options.maxOutputTokens ?? 8_192,
  };
  return { model, stream: streamSimple };
}
