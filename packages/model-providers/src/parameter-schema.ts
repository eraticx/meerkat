import type {
  ModelParameterOverride,
  ModelParameterProperty,
  ModelParameterSchema,
  ModelParameterValue,
} from "./types.js";
import { InvalidModelParametersError } from "./types.js";

/** Common output parameters supported by Pi's OpenAI adapters. */
export const openAICompatibleParameterSchema: ModelParameterSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    maxOutputTokens: {
      type: "integer",
      title: "最大输出 Token",
      description: "单次模型调用允许生成的最大 Token 数。",
      minimum: 1,
    },
  },
};

/** OpenAI Responses can independently request a provider-generated reasoning summary. */
export const openAIResponseParameterSchema: ModelParameterSchema = {
  ...openAICompatibleParameterSchema,
  properties: {
    ...openAICompatibleParameterSchema.properties,
    reasoningSummary: {
      type: "string",
      title: "推理摘要",
      description: "仅控制是否请求推理摘要，不改变推理强度。",
      enum: ["off", "auto"],
      default: "off",
    },
  },
};

/** Parameters exposed by AgentScope's Anthropic chat model, excluding existing reasoning controls. */
export const anthropicParameterSchema: ModelParameterSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    maxOutputTokens: {
      type: "integer",
      title: "最大输出 Token",
      description: "单次 Anthropic 模型调用允许生成的最大 Token 数。",
      default: 8_192,
      minimum: 1,
    },
  },
};

/**
 * Applies one card's shallow parameter overrides to its adapter base schema.
 *
 * @param base - Adapter-wide parameter properties.
 * @param overrides - Card-specific changes; null removes and hidden suppresses a property.
 * @returns A new schema without mutating either input.
 */
export function mergeParameterSchema(
  base: ModelParameterSchema,
  overrides: Readonly<Record<string, ModelParameterOverride | null>>,
): ModelParameterSchema {
  let properties: Record<string, ModelParameterProperty> = { ...base.properties };
  for (const [name, override] of Object.entries(overrides)) {
    if (override === null) {
      properties = withoutProperty(properties, name);
      continue;
    }
    const current = properties[name];
    if (!current) {
      continue;
    }
    if (override.hidden) {
      properties = withoutProperty(properties, name);
      continue;
    }
    const visibleOverride = Object.fromEntries(
      Object.entries(override).filter(([key]) => key !== "hidden"),
    ) as Partial<ModelParameterProperty>;
    properties[name] = { ...current, ...visibleOverride };
  }
  return { type: "object", properties, additionalProperties: false };
}

function withoutProperty(
  properties: Record<string, ModelParameterProperty>,
  excludedName: string,
): Record<string, ModelParameterProperty> {
  return Object.fromEntries(Object.entries(properties).filter(([name]) => name !== excludedName));
}

/**
 * Validates parameter values and applies defaults declared by one model schema.
 *
 * @param schema - Trusted adapter or model-card schema.
 * @param values - Untrusted persisted or API-submitted scalar values.
 * @returns A new record containing validated explicit values and declared defaults.
 * @throws {InvalidModelParametersError} When a name, type, range or enum is invalid.
 */
export function resolveParameterValues(
  schema: ModelParameterSchema,
  values: Readonly<Record<string, ModelParameterValue>> = {},
): Readonly<Record<string, ModelParameterValue>> {
  const resolved: Record<string, ModelParameterValue> = {};
  for (const name of Object.keys(values)) {
    if (!schema.properties[name]) {
      throw new InvalidModelParametersError(`Unsupported model parameter: ${name}`);
    }
  }

  for (const [name, property] of Object.entries(schema.properties)) {
    const value = values[name] ?? property.default;
    if (value === undefined) {
      continue;
    }
    validateParameter(name, property, value);
    resolved[name] = value;
  }
  return resolved;
}

function validateParameter(
  name: string,
  property: ModelParameterProperty,
  value: ModelParameterValue,
): void {
  const matchesType =
    (property.type === "string" && typeof value === "string") ||
    (property.type === "boolean" && typeof value === "boolean") ||
    (property.type === "number" && typeof value === "number" && Number.isFinite(value)) ||
    (property.type === "integer" && typeof value === "number" && Number.isSafeInteger(value));
  if (!matchesType) {
    throw new InvalidModelParametersError(`Invalid value type for model parameter: ${name}`);
  }
  if (typeof value === "number" && property.minimum !== undefined && value < property.minimum) {
    throw new InvalidModelParametersError(`Model parameter is below minimum: ${name}`);
  }
  if (typeof value === "number" && property.maximum !== undefined && value > property.maximum) {
    throw new InvalidModelParametersError(`Model parameter exceeds maximum: ${name}`);
  }
  if (property.enum && !property.enum.includes(value)) {
    throw new InvalidModelParametersError(`Model parameter is not an allowed value: ${name}`);
  }
}
