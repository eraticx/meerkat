/**
 * Reads and trims a required non-empty string field.
 *
 * @param input - Unknown tool input object.
 * @param key - Field name to validate.
 * @returns The trimmed field value.
 */
export function requiredString(input: unknown, key: string): string {
  const value = optionalString(input, key);
  if (!value) {
    throw new Error(`${key} 必须是非空字符串。`);
  }
  return value;
}

/**
 * Reads a required string field without changing its content.
 *
 * @param input - Unknown tool input object.
 * @param key - Field name to validate.
 * @returns The original field value, including whitespace.
 */
export function requiredText(input: unknown, key: string): string {
  if (!input || typeof input !== "object") {
    throw new Error(`${key} 必须是字符串。`);
  }
  const value = (input as Record<string, unknown>)[key];
  if (typeof value !== "string") {
    throw new Error(`${key} 必须是字符串。`);
  }
  return value;
}

/**
 * Reads a required string field that must contain at least one character.
 *
 * @param input - Unknown tool input object.
 * @param key - Field name to validate.
 * @returns The original non-empty field value.
 */
export function requiredNonEmptyText(input: unknown, key: string): string {
  const value = requiredText(input, key);
  if (value.length === 0) {
    throw new Error(`${key} 必须是非空字符串。`);
  }
  return value;
}

/**
 * Reads and trims an optional string field.
 *
 * @param input - Unknown tool input object.
 * @param key - Field name to inspect.
 * @returns The trimmed value, or undefined when the field is absent or not a string.
 */
export function optionalString(input: unknown, key: string): string | undefined {
  if (!input || typeof input !== "object") {
    return undefined;
  }
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim() : undefined;
}

/**
 * Reads an optional bounded safe integer field.
 *
 * @param input - Unknown tool input object.
 * @param key - Field name to validate.
 * @param minimum - Inclusive lower bound.
 * @param maximum - Inclusive upper bound.
 * @returns The integer value, or undefined when the field is absent.
 */
export function optionalInteger(
  input: unknown,
  key: string,
  minimum: number,
  maximum: number,
): number | undefined {
  if (!input || typeof input !== "object") {
    return undefined;
  }
  const value = (input as Record<string, unknown>)[key];
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new Error(`${key} 必须是 ${minimum} 到 ${maximum} 之间的整数。`);
  }
  return value as number;
}

/**
 * Creates a JSON Schema string property.
 *
 * @param description - Model-visible field description.
 * @returns A JSON Schema fragment for a string.
 */
export function stringProperty(description: string): Record<string, unknown> {
  return { type: "string", description };
}

/**
 * Creates a JSON Schema boolean property.
 *
 * @param description - Model-visible field description.
 * @returns A JSON Schema fragment for a boolean.
 */
export function booleanProperty(description: string): Record<string, unknown> {
  return { type: "boolean", description };
}

/**
 * Creates a bounded JSON Schema integer property.
 *
 * @param description - Model-visible field description.
 * @param minimum - Inclusive lower bound.
 * @param maximum - Inclusive upper bound.
 * @returns A JSON Schema fragment for a bounded integer.
 */
export function integerProperty(
  description: string,
  minimum: number,
  maximum: number,
): Record<string, unknown> {
  return { type: "integer", minimum, maximum, description };
}

/**
 * Creates a closed JSON Schema object.
 *
 * @param properties - Named property schemas.
 * @param required - Required property names.
 * @returns A JSON Schema object that rejects undeclared fields.
 */
export function objectSchema(
  properties: Record<string, Record<string, unknown>>,
  required: string[] = [],
): Record<string, unknown> {
  return { type: "object", properties, required, additionalProperties: false };
}
