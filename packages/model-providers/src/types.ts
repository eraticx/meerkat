import type {
  Api,
  AssistantMessageEventStream,
  Context,
  Model,
  ModelThinkingLevel,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";

/** Chat request protocols implemented by this adapter package. */
export type ChatModelProviderType =
  "openai-compatible" | "openai-response" | "anthropic" | "google";

export type ChatModelCapability = "vision" | "reasoning" | "tools";
/** Editable capabilities; thinking is always resolved from Pi. */
export type ChatModelConfigurationCapability = "vision" | "tools";
export type ModelParameterValue = string | number | boolean;

export interface ModelParameterProperty {
  readonly type: "string" | "number" | "integer" | "boolean";
  readonly title: string;
  readonly description?: string;
  readonly default?: ModelParameterValue;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly enum?: readonly ModelParameterValue[];
}

export interface ModelParameterSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, ModelParameterProperty>>;
  readonly additionalProperties: false;
}

export interface ModelParameterOverride {
  readonly title?: string;
  readonly description?: string;
  readonly default?: ModelParameterValue;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly enum?: readonly ModelParameterValue[];
  readonly hidden?: boolean;
}

/** Adapter-owned declarative metadata for one selectable chat model. */
export interface ProviderChatModelCard {
  /** Provider-scoped stable identifier persisted by catalog-backed configurations. */
  readonly id: string;
  /** External model identifier sent to the provider API. */
  readonly name: string;
  /** Human-readable name displayed by Desktop. */
  readonly label: string;
  /** Lifecycle state used to warn or prevent new selections. */
  readonly status: "active" | "deprecated" | "sunset";
  /** Accepted input MIME types used to derive attachment controls. */
  readonly inputTypes: readonly string[];
  /** Produced MIME types, including reasoning when available. */
  readonly outputTypes: readonly string[];
  /** Maximum context window in tokens. */
  readonly contextSize: number;
  /** Maximum provider output in tokens. */
  readonly outputSize: number;
  /** Meerkat runtime features enabled for this model. */
  readonly capabilities: readonly ChatModelCapability[];
  /** Read-only levels resolved by Pi, never persisted as user model configuration. */
  readonly thinkingLevels: readonly ModelThinkingLevel[];
  /** Final parameter schema after applying per-model overrides. */
  readonly parameterSchema: ModelParameterSchema;
  /** Raw card-specific changes retained for API inspection. */
  readonly parameterOverrides: Readonly<Record<string, ModelParameterOverride | null>>;
}

/** Credential and model values required to create one provider-backed language model. */
export interface CreateProviderChatModelOptions {
  /** Request protocol selected by the configured model. */
  readonly type: ChatModelProviderType;
  /** Required OpenAI-style endpoint or optional native-provider proxy endpoint. */
  readonly baseURL?: string;
  /** Optional OpenAI-style token or required native-provider API key. */
  readonly apiKey?: string;
  /** External provider model identifier. */
  readonly modelId: string;
  readonly contextLength?: number;
  readonly outputLength?: number;
  readonly capabilities?: readonly ChatModelConfigurationCapability[];
  /** Saved selectable levels; omitted only when reading Pi prefill metadata. */
  readonly thinkingLevels?: readonly ModelThinkingLevel[];
  /** Anthropic request mode; known models are prefilled from Pi. */
  readonly thinkingMode?: "adaptive" | "budget";
  /** Catalog reference used to resolve final parameter constraints. */
  readonly cardId?: string;
  /** Persisted scalar values validated before each adapter is created. */
  readonly parameters?: Readonly<Record<string, ModelParameterValue>>;
}

/** Credential values used to query a provider's standard model-list endpoint. */
export interface ListProviderModelsOptions {
  /** Shared API root; discovery uses the standard OpenAI-style GET /models route. */
  readonly baseURL: string;
  /** Optional bearer token forwarded only to the provider endpoint. */
  readonly apiKey?: string;
  /** Cancels the upstream request when the caller disconnects or times out. */
  readonly signal?: AbortSignal;
}

/** Minimal provider model metadata used to populate the model ID control. */
export interface ProviderAvailableModel {
  /** External model identifier accepted by subsequent generation requests. */
  readonly id: string;
}

/** Pi model and stream consumed directly by Backend ModelRuntime registration. */
export interface ConfiguredProviderChatModel {
  readonly model: Model<Api>;
  readonly streamSimple: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
  readonly apiKey?: string;
}

/** Normalized values persisted after a catalog or custom model is validated. */
export interface ResolvedChatModelConfiguration {
  readonly modelId: string;
  readonly label: string;
  readonly contextLength?: number;
  readonly outputLength?: number;
  readonly capabilities: readonly ChatModelConfigurationCapability[];
  readonly parameters: Readonly<Record<string, ModelParameterValue>>;
}

/** Signals that model parameters do not satisfy the adapter's exposed schema. */
export class InvalidModelParametersError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "InvalidModelParametersError";
  }
}

/** Signals that a configured catalog card no longer exists for its provider. */
export class ModelCardNotFoundError extends Error {
  public constructor(cardId: string) {
    super(`Model card not found: ${cardId}`);
    this.name = "ModelCardNotFoundError";
  }
}
