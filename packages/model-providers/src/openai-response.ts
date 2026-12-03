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
}

/** Creates a Responses model, preserving Pi's known reasoning constraints for the external ID. */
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
  return { model, stream: streamSimple };
}
