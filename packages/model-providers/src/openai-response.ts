import { streamSimple } from "@earendil-works/pi-ai/api/openai-responses";
import type { Model } from "@earendil-works/pi-ai";

import { resolvePiThinking } from "./pi-thinking.js";

/** Connection values required to create one OpenAI Responses model. */
export interface OpenAIResponseModelOptions {
  baseURL: string;
  modelId: string;
  apiKey?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  vision?: boolean;
  /** Defaults to off; auto keeps the summary Pi requests when reasoning is enabled. */
  reasoningSummary?: "off" | "auto";
}

/**
 * Creates a Responses model without altering Pi's known reasoning constraints.
 * @param options - Endpoint, external model metadata and reasoning summary preference.
 * @returns The Pi model and a stream that honors the summary preference.
 */
export function createOpenAIResponseModel(options: OpenAIResponseModelOptions): {
  model: Model<"openai-responses">;
  stream: typeof streamSimple;
} {
  const model: Model<"openai-responses"> = {
    id: options.modelId,
    name: options.modelId,
    api: "openai-responses",
    provider: "meerkat-openai-response",
    baseUrl: options.baseURL,
    ...resolvePiThinking("openai-responses", options.modelId, { provider: "openai" }),
    input: options.vision ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: options.contextLength ?? 128_000,
    maxTokens: options.maxOutputTokens ?? 8_192,
  };
  const stream: typeof streamSimple =
    options.reasoningSummary === "auto"
      ? streamSimple
      : (requestModel, context, streamOptions) =>
          streamSimple(requestModel, context, {
            ...streamOptions,
            onPayload: async (payload, model) => {
              const replacement = await streamOptions?.onPayload?.(payload, model);
              return omitReasoningSummary(replacement === undefined ? payload : replacement);
            },
          });
  return { model, stream };
}

/** Pi adds summary: "auto" when reasoning is enabled; omit only that field before sending. */
function omitReasoningSummary(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  const reasoning = payload["reasoning"];
  if (!isRecord(reasoning) || !Object.hasOwn(reasoning, "summary")) return payload;
  const nextReasoning = { ...reasoning };
  delete nextReasoning["summary"];
  return { ...payload, reasoning: nextReasoning };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
