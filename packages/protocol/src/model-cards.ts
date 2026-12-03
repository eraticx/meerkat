import { z } from "zod";

import { piThinkingLevelSchema } from "./pi-wire-common.js";

/** Runtime features that affect Meerkat chat controls and tool injection. */
export const modelCapabilitySchema = z.enum(["vision", "reasoning", "tools"]);

export type ModelCapability = z.infer<typeof modelCapabilitySchema>;

/** Editable model capabilities; thinking support is read from Pi. */
export const modelConfigurationCapabilitySchema = z.enum(["vision", "tools"]);
export type ModelConfigurationCapability = z.infer<typeof modelConfigurationCapabilitySchema>;

/** Configurable Pi levels; an empty list disables application-controlled thinking. */
export const modelThinkingLevelsSchema = z
  .array(piThinkingLevelSchema)
  .max(7)
  .superRefine((levels, context) => {
    if (new Set(levels).size !== levels.length) {
      context.addIssue({ code: "custom", message: "Thinking levels must be unique" });
    }
  });

/** Anthropic wire mode, independent of the selectable levels. */
export const modelThinkingModeSchema = z.enum(["adaptive", "budget"]);
export type ModelThinkingMode = z.infer<typeof modelThinkingModeSchema>;

/** Lifecycle state advertised by a provider-owned chat model card. */
export const modelLifecycleSchema = z.enum(["active", "deprecated", "sunset"]);

export type ModelLifecycle = z.infer<typeof modelLifecycleSchema>;

/** Scalar model parameter value accepted by the dynamic settings form. */
export const modelParameterValueSchema = z.union([z.string(), z.number().finite(), z.boolean()]);

export type ModelParameterValue = z.infer<typeof modelParameterValueSchema>;

/** Persisted values for provider-neutral or provider-specific model parameters. */
export const modelParameterValuesSchema = z
  .record(z.string().trim().min(1).max(100), modelParameterValueSchema)
  .superRefine((values, context) => {
    if (Object.keys(values).length > 32) {
      context.addIssue({ code: "custom", message: "A model can configure at most 32 parameters" });
    }
  });

export type ModelParameterValues = z.infer<typeof modelParameterValuesSchema>;

/** Supported JSON Schema property subset used to render one model parameter control. */
export const modelParameterPropertySchema = z
  .object({
    type: z.enum(["string", "number", "integer", "boolean"]),
    title: z.string().trim().min(1).max(100),
    description: z.string().trim().min(1).max(500).optional(),
    default: modelParameterValueSchema.optional(),
    minimum: z.number().finite().optional(),
    maximum: z.number().finite().optional(),
    enum: z.array(modelParameterValueSchema).min(1).max(100).optional(),
  })
  .strict();

export type ModelParameterProperty = z.infer<typeof modelParameterPropertySchema>;

/** JSON Schema object exposed to Desktop for dynamic model parameter controls. */
export const modelParameterSchema = z
  .object({
    type: z.literal("object"),
    properties: z.record(z.string().trim().min(1).max(100), modelParameterPropertySchema),
    additionalProperties: z.literal(false),
  })
  .strict();

export type ModelParameterSchema = z.infer<typeof modelParameterSchema>;

/** Per-model property changes applied over an adapter's base parameter schema. */
export const modelParameterOverrideSchema = z
  .object({
    title: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().min(1).max(500).optional(),
    default: modelParameterValueSchema.optional(),
    minimum: z.number().finite().optional(),
    maximum: z.number().finite().optional(),
    enum: z.array(modelParameterValueSchema).min(1).max(100).optional(),
    hidden: z.boolean().optional(),
  })
  .strict();

export type ModelParameterOverride = z.infer<typeof modelParameterOverrideSchema>;

const mimeTypeSchema = z
  .string()
  .trim()
  .min(3)
  .max(100)
  .regex(/^[a-z0-9!#$&^_.+-]+\/(?:\*|[a-z0-9!#$&^_.+-]+)$/);

/** Declarative chat model metadata used for selection, constraints and parameter rendering. */
export const chatModelCardSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(200),
    label: z.string().trim().min(1).max(200),
    status: modelLifecycleSchema,
    inputTypes: z.array(mimeTypeSchema).min(1).max(32),
    outputTypes: z.array(mimeTypeSchema).min(1).max(32),
    contextSize: z.number().int().min(1),
    outputSize: z.number().int().min(1),
    capabilities: z.array(modelCapabilitySchema).max(3),
    thinkingLevels: modelThinkingLevelsSchema,
    parameterSchema: modelParameterSchema,
    parameterOverrides: z.record(
      z.string().trim().min(1).max(100),
      z.union([modelParameterOverrideSchema, z.null()]),
    ),
  })
  .strict();

export type ChatModelCard = z.infer<typeof chatModelCardSchema>;
