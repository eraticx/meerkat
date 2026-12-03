import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";

import { InvalidModelParametersError } from "./types.js";

const levels: readonly ModelThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/**
 * Applies saved controls to a Pi model without changing the provider's streaming implementation.
 * @param model - Pi-prefilled model; known native mappings remain intact for enabled levels.
 * @param selected - Saved levels; empty disables control, undefined keeps Pi's metadata.
 * @param mode - Optional Anthropic wire mode, required for thinking on an unrecognized Claude model.
 * @returns Model with exactly the configured levels available to Pi Session and auxiliary calls.
 * @throws {InvalidModelParametersError} For a mode on another API or missing mode on an unknown Anthropic model.
 */
export function configureModelThinking<TApi extends Api>(
  model: Model<TApi>,
  selected: readonly ModelThinkingLevel[] | undefined,
  mode: "adaptive" | "budget" | undefined,
): Model<TApi> {
  if (mode && model.api !== "anthropic-messages") {
    throw new InvalidModelParametersError("Thinking mode is only supported by Anthropic models");
  }
  if (selected === undefined) return model;
  const reasoning = selected.some((level) => level !== "off");
  const effectiveMode =
    mode ??
    (model.compat && "forceAdaptiveThinking" in model.compat && model.compat.forceAdaptiveThinking
      ? "adaptive"
      : undefined);
  if (model.api === "anthropic-messages" && reasoning && !effectiveMode && !model.reasoning) {
    throw new InvalidModelParametersError("请选择自定义 Anthropic 模型的思考模式。");
  }
  const thinkingLevelMap: ThinkingLevelMap = {};
  for (const level of levels) {
    if (!selected.includes(level)) thinkingLevelMap[level] = null;
    else if (typeof model.thinkingLevelMap?.[level] === "string")
      thinkingLevelMap[level] = model.thinkingLevelMap[level];
    else if (level === "xhigh" || level === "max") thinkingLevelMap[level] = level;
  }
  return {
    ...model,
    reasoning,
    thinkingLevelMap,
    ...(model.api === "anthropic-messages" && effectiveMode
      ? {
          compat: {
            ...model.compat,
            forceAdaptiveThinking: effectiveMode === "adaptive",
          } as unknown as NonNullable<Model<TApi>["compat"]>,
        }
      : {}),
  };
}
