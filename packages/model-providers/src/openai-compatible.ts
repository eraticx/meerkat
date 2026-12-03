import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
} from "@earendil-works/pi-ai";

import { resolvePiThinking } from "./pi-thinking.js";

const EMPTY_THINK_PREFIX = /^\s*<think>\s*<\/think>\s*/i;

/** Connection values required to create one OpenAI-compatible chat model. */
export interface OpenAICompatibleModelOptions {
  baseURL: string;
  modelId: string;
  apiKey?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  vision?: boolean;
}

/** Creates a Pi OpenAI Completions model and its native stream function. */
export function createOpenAICompatibleModel(options: OpenAICompatibleModelOptions): {
  model: Model<"openai-completions">;
  stream: typeof streamSimple;
} {
  const model: Model<"openai-completions"> = {
    id: options.modelId,
    name: options.modelId,
    api: "openai-completions",
    provider: "meerkat-openai-compatible",
    baseUrl: options.baseURL,
    ...resolvePiThinking("openai-completions", options.modelId, { baseURL: options.baseURL }),
    input: options.vision ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: options.contextLength ?? 128_000,
    maxTokens: options.maxOutputTokens ?? 8_192,
  };
  const stream: typeof streamSimple = (requestModel, context, streamOptions) =>
    normalizeOpenAICompatibleStream(streamSimple(requestModel, context, streamOptions));
  return { model, stream };
}

/** Normalizes reasoning-aware responses before Pi persists or replays them. */
function normalizeOpenAICompatibleStream(
  source: AssistantMessageEventStream,
): AssistantMessageEventStream {
  const target = createAssistantMessageEventStream();
  void (async () => {
    for await (const event of source) {
      if (event.type === "done") {
        target.push({ ...event, message: normalizeAssistantMessage(event.message) });
      } else if (event.type === "error") {
        target.push({ ...event, error: normalizeAssistantMessage(event.error) });
      } else {
        target.push(event);
      }
    }
  })();
  return target;
}

/** Removes empty textual thinking markers and restores reasoning-before-answer order. */
function normalizeAssistantMessage(message: AssistantMessage): AssistantMessage {
  if (!message.content.some((block) => block.type === "thinking")) return message;

  const content = [...message.content];
  const originalTextIndex = content.findIndex((block) => block.type === "text");
  const originalText = content[originalTextIndex];
  if (originalText?.type === "text") {
    const text = originalText.text.replace(EMPTY_THINK_PREFIX, "");
    if (text !== originalText.text) {
      if (text) content[originalTextIndex] = { ...originalText, text };
      else content.splice(originalTextIndex, 1);
    }
  }

  const textIndex = content.findIndex((block) => block.type === "text");
  const thinkingIndex = content.findIndex((block) => block.type === "thinking");
  if (textIndex >= 0 && thinkingIndex > textIndex) {
    const thinking = content.splice(thinkingIndex, 1)[0];
    if (thinking) content.splice(textIndex, 0, thinking);
  }

  return { ...message, content };
}
