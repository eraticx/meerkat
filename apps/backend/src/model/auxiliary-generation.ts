import {
  clampThinkingLevel,
  type Api,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";

const REASONING_OUTPUT_TOKENS = 8_192;

/**
 * Uses the lowest supported reasoning level for short, single-response generation tasks.
 * @param model - Pi model whose thinking map declares unsupported levels as null.
 * @param outputTokens - Text-only output budget; reasoning requires room under the total token cap.
 * @returns Bounded stream options that preserve model constraints instead of forcing reasoning off.
 */
export function auxiliaryGenerationOptions(
  model: Model<Api>,
  outputTokens: number,
): Pick<SimpleStreamOptions, "reasoning" | "maxTokens"> {
  const reasoning = clampThinkingLevel(model, "off");
  const requiresReasoning =
    reasoning !== "off" ||
    (model.reasoning &&
      typeof model.thinkingLevelMap?.off === "string" &&
      model.thinkingLevelMap.off !== "none" &&
      model.thinkingLevelMap.off !== "off");
  return {
    ...(reasoning === "off" ? {} : { reasoning }),
    maxTokens: Math.min(
      model.maxTokens,
      requiresReasoning ? Math.max(outputTokens, REASONING_OUTPUT_TOKENS) : outputTokens,
    ),
  };
}
