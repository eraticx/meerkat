import { streamSimple } from "@earendil-works/pi-ai/api/google-generative-ai";
import { clampThinkingLevel, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";

import { resolvePiThinking } from "./pi-thinking.js";

const NATIVE_GOOGLE_THINKING_LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh"]);

interface GoogleThinkingLevelOverride {
  readonly enabled: boolean;
  readonly thinkingLevel: string;
}

/** Connection values required to create one Google Generative AI model. */
export interface GoogleModelOptions {
  modelId: string;
  baseURL?: string;
  contextLength?: number;
  maxOutputTokens?: number;
}

/** Creates a Pi Google Generative AI model and its native stream function. */
export function createGoogleModel(options: GoogleModelOptions): {
  model: Model<"google-generative-ai">;
  stream: typeof streamSimple;
} {
  const model: Model<"google-generative-ai"> = {
    id: options.modelId,
    name: options.modelId,
    api: "google-generative-ai",
    provider: "google",
    baseUrl: options.baseURL ?? "https://generativelanguage.googleapis.com/v1beta",
    ...resolvePiThinking("google-generative-ai", options.modelId, { provider: "google" }),
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: options.contextLength ?? 1_000_000,
    maxTokens: options.maxOutputTokens ?? 8_192,
  };
  const stream: typeof streamSimple = (requestModel, context, streamOptions) => {
    const override = resolveExtendedGoogleThinking(requestModel, streamOptions);
    if (!override) return streamSimple(requestModel, context, streamOptions);
    // pi-ai 1.8.0 natively maps minimal/low/medium/high/xhigh; bypass its allowlist with "high"
    // only when forwarding further extended thinking levels (such as custom "max") on the payload.
    const safeModel: Model<"google-generative-ai"> = {
      ...requestModel,
      thinkingLevelMap: override.enabled
        ? { ...requestModel.thinkingLevelMap, high: "high" }
        : {
            off: null,
            minimal: null,
            low: null,
            medium: null,
            high: "high",
            xhigh: null,
            max: null,
          },
    };
    const nextOptions: SimpleStreamOptions = {
      ...streamOptions,
      ...(override.enabled ? { reasoning: "high" } : {}),
      onPayload: async (payload) => {
        const rewritten = applyGoogleThinkingLevel(payload, override);
        const callerPayload = await streamOptions?.onPayload?.(rewritten, requestModel);
        return callerPayload ?? rewritten;
      },
    };
    return streamSimple(safeModel, context, nextOptions);
  };
  return { model, stream };
}

/** Detects configured thinking levels outside pi-ai's built-in 4-level Google mapping. */
function resolveExtendedGoogleThinking(
  model: Model<"google-generative-ai">,
  options: SimpleStreamOptions | undefined,
): GoogleThinkingLevelOverride | undefined {
  if (!model.reasoning) return undefined;
  const enabled = options?.reasoning !== undefined;
  const clamped = clampThinkingLevel(model, options?.reasoning ?? "off");
  if (clamped === "off") return undefined;
  const mapped = model.thinkingLevelMap?.[clamped];
  const resolved = (typeof mapped === "string" ? mapped : clamped).toLowerCase();
  if (NATIVE_GOOGLE_THINKING_LEVELS.has(resolved)) return undefined;
  return { enabled, thinkingLevel: resolved.toUpperCase() };
}

/** Rewrites thinkingConfig.thinkingLevel on the Google request payload without mutating input. */
function applyGoogleThinkingLevel(
  payload: unknown,
  override: GoogleThinkingLevelOverride,
): unknown {
  if (!isRecord(payload) || !isRecord(payload["config"])) return payload;
  const config = payload["config"];
  const currentThinkingConfig = config["thinkingConfig"];
  if (
    !override.enabled &&
    (!isRecord(currentThinkingConfig) || !("thinkingLevel" in currentThinkingConfig))
  ) {
    return payload;
  }
  return {
    ...payload,
    config: {
      ...config,
      thinkingConfig: override.enabled
        ? { includeThoughts: true, thinkingLevel: override.thinkingLevel }
        : { thinkingLevel: override.thinkingLevel },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
