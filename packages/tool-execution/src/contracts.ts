import type { ConstrainedSamplingConfig } from "@earendil-works/pi-ai";
import { Type, type Static, type TSchema } from "typebox";
import type {
  AgentTool as PiAgentTool,
  AgentToolResult,
  AgentToolUpdateCallback,
} from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";

/** Session permission presets used by Meerkat's Pi authorization hook. */
export type AgentPermissionMode = "auto-approve" | "full-access";

/** Final policy outcome for one schema-validated tool call. */
export type AgentPermissionBehavior = "allow" | "ask" | "deny";

/** Conservative tool visibility hint retained by the built-in tool catalog. */
export type AgentRequestIntent = "read-only" | "mutating" | "general";

/** Mutable policy context for one Session. */
export interface AgentPermissionContext {
  mode: AgentPermissionMode;
}

/** Runtime values made available to a Meerkat tool executor. */
export interface AgentToolExecutionContext {
  sessionId?: string;
  toolCallId: string;
  permissionMode?: AgentPermissionMode;
  userApproved?: boolean;
  abortSignal?: AbortSignal;
}

/** One simple JSON Schema property used by existing built-in tools. */
export class ToolParameter {
  public constructor(
    public readonly name: string,
    public readonly type: string,
    public readonly description: string,
    public readonly required = true,
    defaultValue?: unknown,
  ) {
    this.default = defaultValue;
  }

  public readonly default: unknown;
}

/** Model-visible content and structured details returned by one Meerkat tool. */
export type ToolResult<TDetails = unknown> = AgentToolResult<TDetails>;

/**
 * Creates a text result without serializing structured details into model content.
 * @param text - Business output visible to both the model and Desktop.
 * @param details - Structured values retained for internal consumers.
 * @returns One Pi result with a single text block.
 */
export function textToolResult<TDetails>(text: string, details: TDetails): ToolResult<TDetails> {
  return { content: [{ type: "text", text }], details };
}

/**
 * Executes one validated tool call and returns Pi results directly.
 * @param input - Validated tool arguments.
 * @param context - Session execution identity, permission and cancellation state.
 * @returns One result or cumulative streamed snapshots ending with the final result.
 */
export type ToolExecutor = (
  input: unknown,
  context: AgentToolExecutionContext,
  runtimeContext?: unknown,
) => AsyncIterable<ToolResult> | Promise<ToolResult> | ToolResult;

/** Unverified MCP-compatible hints; Meerkat authorization does not trust them as approval. */
export interface ToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

/** Tool execution options, including the schema of machine-readable successful results. */
export interface ToolOptions {
  readonly name: string;
  readonly label?: string;
  readonly description: string;
  readonly parameters?: readonly ToolParameter[];
  readonly inputSchema?: Record<string, unknown>;
  readonly parameterSchema?: TSchema;
  /** JSON Schema of successful structuredContent, independent of model-visible content. */
  readonly outputSchema?: Record<string, unknown> | TSchema;
  readonly annotations?: ToolAnnotations;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: readonly string[];
  readonly constrainedSampling?: false | ConstrainedSamplingConfig;
  readonly prepareArguments?: (args: unknown) => Static<TSchema>;
  readonly execute?: ToolExecutor;
  readonly executionMode?: "sequential" | "parallel";
}

/** Structural subset shared by Pi's public tool definitions and Meerkat's execution boundary. */
export interface NativeToolDefinition<
  TParameters extends TSchema = TSchema,
  TDetails = unknown,
  TRuntimeContext = unknown,
> {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: readonly string[];
  readonly parameters: TParameters;
  /** JSON Schema of successful structuredContent returned to programmatic callers. */
  readonly outputSchema?: TSchema;
  readonly annotations?: ToolAnnotations;
  readonly constrainedSampling?: false | ConstrainedSamplingConfig;
  readonly prepareArguments?: (args: unknown) => Static<TParameters>;
  readonly executionMode?: "sequential" | "parallel";
  execute(
    toolCallId: string,
    input: Static<TParameters>,
    signal: AbortSignal | undefined,
    onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
    runtimeContext: TRuntimeContext,
  ): Promise<AgentToolResult<TDetails>>;
}

/** Pi custom-tool definition emitted after Meerkat policy and execution wrapping. */
export interface RegisteredToolDefinition {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly promptSnippet?: string;
  readonly promptGuidelines?: string[];
  readonly parameters: TSchema;
  /** JSON Schema of successful structuredContent, retained through policy/execution wrapping. */
  readonly outputSchema?: TSchema;
  readonly annotations?: ToolAnnotations;
  readonly constrainedSampling?: false | ConstrainedSamplingConfig;
  readonly prepareArguments?: (args: unknown) => Static<TSchema>;
  readonly executionMode?: "sequential" | "parallel";
  execute(
    toolCallId: string,
    input: Static<TSchema>,
    signal: AbortSignal | undefined,
    onUpdate: AgentToolUpdateCallback<unknown> | undefined,
    runtimeContext: unknown,
  ): Promise<AgentToolResult<unknown>>;
}

/**
 * Meerkat tool definition exposed directly as a Pi AgentTool.
 *
 * Executors provide Pi text/image blocks and structured details explicitly.
 */
export class Tool implements PiAgentTool {
  public readonly name: string;
  public readonly label: string;
  public readonly description: string;
  public readonly inputSchema: Record<string, unknown>;
  public readonly parameters: TSchema;
  public readonly outputSchema?: TSchema;
  public readonly annotations?: ToolAnnotations;
  public readonly promptSnippet?: string;
  public readonly promptGuidelines?: readonly string[];
  public readonly constrainedSampling?: false | ConstrainedSamplingConfig;
  public readonly prepareArguments?: (args: unknown) => Static<TSchema>;
  public readonly replay = "never" as const;
  public readonly executionMode?: "sequential" | "parallel";
  private readonly executor: ToolExecutor | undefined;

  public constructor(options: ToolOptions) {
    this.name = options.name;
    this.label = options.label ?? options.name;
    this.description = options.description;
    this.inputSchema = options.inputSchema ?? parametersToSchema(options.parameters ?? []);
    this.parameters = options.parameterSchema ?? Type.Unsafe(this.inputSchema);
    if (options.outputSchema !== undefined)
      this.outputSchema = Type.Unsafe(options.outputSchema as Record<string, unknown>);
    if (options.annotations) this.annotations = { ...options.annotations };
    this.executor = options.execute;
    if (options.promptSnippet) this.promptSnippet = options.promptSnippet;
    if (options.promptGuidelines) this.promptGuidelines = [...options.promptGuidelines];
    if (options.constrainedSampling) this.constrainedSampling = options.constrainedSampling;
    if (options.prepareArguments) this.prepareArguments = options.prepareArguments;
    if (options.executionMode) this.executionMode = options.executionMode;
  }

  /** @returns Whether this tool can execute inside the Backend process. */
  public get hasExecutor(): boolean {
    return this.executor !== undefined;
  }

  /** Runs the registered executor for execution tracking and external-tool handling. */
  public run(
    input: unknown,
    context: AgentToolExecutionContext,
    runtimeContext?: unknown,
  ): ReturnType<ToolExecutor> {
    if (!this.executor) throw new Error(`工具 ${this.name} 没有原始结果执行器。`);
    return this.executor(input, context, runtimeContext);
  }

  /**
   * Executes a registered tool and passes its explicit Pi result to the agent.
   *
   * @param input - Schema-validated arguments supplied by Pi.
   * @param context - Meerkat execution identity, permission and cancellation state.
   * @param onUpdate - Optional callback receiving normalized partial results.
   * @param runtimeContext - Pi runtime context used by native-definition subclasses.
   * @returns The final Pi tool result; executor failures are propagated to Pi.
   */
  public async executeRegistered(
    input: unknown,
    context: AgentToolExecutionContext,
    onUpdate?: AgentToolUpdateCallback<unknown>,
    runtimeContext?: unknown,
  ): Promise<AgentToolResult<unknown>> {
    const result = this.run(input, context, runtimeContext);
    let output: ToolResult | undefined;
    if (isAsyncIterable(result)) {
      for await (const partial of result) {
        output = partial;
        onUpdate?.(partial);
      }
    } else {
      output = await result;
    }
    if (!output) throw new Error(`工具 ${this.name} 未返回结果。`);
    return output;
  }

  /** Executes through Pi's native AgentTool contract. */
  public async execute(
    toolCallId: string,
    input: Static<TSchema>,
    signal?: AbortSignal,
    onUpdate?: AgentToolUpdateCallback<unknown>,
  ): Promise<AgentToolResult<unknown>> {
    return this.executeRegistered(
      input,
      {
        toolCallId,
        ...(signal ? { abortSignal: signal } : {}),
      },
      onUpdate,
    );
  }
}

class NativeDefinitionTool<TParameters extends TSchema, TDetails, TRuntimeContext> extends Tool {
  public constructor(
    private readonly definition: NativeToolDefinition<TParameters, TDetails, TRuntimeContext>,
  ) {
    super({
      name: definition.name,
      label: definition.label,
      description: definition.description,
      inputSchema: definition.parameters as Record<string, unknown>,
      parameterSchema: definition.parameters,
      ...(definition.outputSchema === undefined ? {} : { outputSchema: definition.outputSchema }),
      ...(definition.annotations ? { annotations: definition.annotations } : {}),
      ...(definition.promptSnippet ? { promptSnippet: definition.promptSnippet } : {}),
      ...(definition.promptGuidelines ? { promptGuidelines: definition.promptGuidelines } : {}),
      ...(definition.constrainedSampling
        ? { constrainedSampling: definition.constrainedSampling }
        : {}),
      ...(definition.prepareArguments ? { prepareArguments: definition.prepareArguments } : {}),
      ...(definition.executionMode ? { executionMode: definition.executionMode } : {}),
    });
  }

  public override get hasExecutor(): boolean {
    return true;
  }

  public override executeRegistered(
    input: unknown,
    context: AgentToolExecutionContext,
    onUpdate?: AgentToolUpdateCallback<unknown>,
    runtimeContext?: unknown,
  ): Promise<AgentToolResult<unknown>> {
    return this.definition.execute(
      context.toolCallId,
      input as Static<TParameters>,
      context.abortSignal,
      onUpdate as AgentToolUpdateCallback<TDetails> | undefined,
      runtimeContext as TRuntimeContext,
    );
  }
}

export type AgentTool = Tool;
export type ToolSet = Readonly<Record<string, Tool>>;
export type AgentToolSet = ToolSet;

/** Tool-specific policy result. */
export interface AgentToolPermissionCheck {
  behavior: AgentPermissionBehavior | "passthrough";
  reason?: string;
}

/** Authorization metadata associated with one native Pi tool. */
export interface AgentToolPermission {
  kind: "read" | "edit" | "command" | "other";
  check?: (
    input: unknown,
    context: AgentPermissionContext,
  ) => AgentToolPermissionCheck | Promise<AgentToolPermissionCheck>;
}

/** Authorization and result-persistence metadata associated with one native Pi tool. */
export interface ToolRegistrationMetadata {
  readonly permission?: AgentToolPermission;
  readonly requiresApproval?: boolean;
  /** Marks native MCP results for durable preservation without changing other tools' details. */
  readonly resultSource?: "mcp";
}

const registrationMetadata = new WeakMap<Tool, ToolRegistrationMetadata>();

export function attachToolRegistrationMetadata<T extends Tool>(
  tool: T,
  metadata: ToolRegistrationMetadata,
): T {
  registrationMetadata.set(tool, metadata);
  return tool;
}

export function getToolRegistrationMetadata(tool: Tool): ToolRegistrationMetadata | null {
  return registrationMetadata.get(tool) ?? null;
}

/**
 * Creates a Pi tool while keeping permission and result-source metadata out of its declaration.
 * @param options - Input/output schemas, executor, unverified hints and Meerkat registration policy.
 * @returns A tool retaining structured-result semantics through subsequent execution wrapping.
 */
export function createRegisteredTool(options: ToolOptions & ToolRegistrationMetadata): Tool {
  const { permission, requiresApproval, resultSource, ...toolOptions } = options;
  return attachToolRegistrationMetadata(new Tool(toolOptions), {
    ...(permission ? { permission } : {}),
    ...(requiresApproval !== undefined ? { requiresApproval } : {}),
    ...(resultSource ? { resultSource } : {}),
  });
}

/**
 * Wraps one Pi-native definition with Meerkat policy and execution metadata.
 *
 * @param definition - Definition returned by Pi's public `createXToolDefinition()` factories.
 * @param metadata - Meerkat permission and approval policy applied before execution.
 * @returns A registry tool retaining Pi schema, prompt, argument and result semantics.
 */
export function createRegisteredToolDefinition<
  TParameters extends TSchema,
  TDetails,
  TRuntimeContext,
>(
  definition: NativeToolDefinition<TParameters, TDetails, TRuntimeContext>,
  metadata: ToolRegistrationMetadata = {},
): Tool {
  const tool = new NativeDefinitionTool(definition);
  return attachToolRegistrationMetadata(tool, metadata);
}

export interface ToolDescriptor {
  readonly name: string;
  readonly version: string;
  readonly schemaFingerprint: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly capability: string;
  readonly risk: "low" | "medium" | "high";
}

/** Origin of a call; nested calls retain their parent and model-issued root identity. */
export interface ToolCallIdentity {
  /** Originating assistant message ID, scoped to its Session; nested calls inherit the same ID. */
  readonly messageId: string;
  readonly parentToolCallId?: string;
  readonly rootToolCallId?: string;
}

/** Schema-validated invocation with durable origin, permissions and cancellation. */
export interface ToolInvocation extends ToolCallIdentity {
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: unknown;
  readonly permissionMode: AgentPermissionMode;
  readonly workspaceScope?: string;
  readonly abortSignal?: AbortSignal;
}

export interface ToolAuthorizationDecision {
  readonly behavior: AgentPermissionBehavior;
  readonly reason?: string;
}

/** Final tool output prepared for Pi; SQLite retains execution state without the result payload. */
export interface ToolResultMaterial {
  readonly content: AgentToolResult<unknown>["content"];
  readonly details?: unknown;
  readonly usage?: AgentToolResult<unknown>["usage"];
  /** Bounded recovery summary for orchestrators; Pi adds the live summary itself. */
  readonly nestedCalls?: ToolResultMessage["nestedCalls"];
  /** Measured Pi executor duration; omitted when unknown and never derived from approval/wall-clock timestamps. */
  readonly durationMs?: number;
  readonly isError: boolean;
}

export interface ToolRegistry {
  /** Installs or replaces a dynamically registered tool and its policy descriptor. */
  registerTool(tool: Tool): void;
  listDescriptors(): readonly ToolDescriptor[];
  getTool(toolName: string): Tool | null;
  getDescriptor(toolName: string): ToolDescriptor | null;
  getRegistrationMetadata(toolName: string): ToolRegistrationMetadata | null;
}

/** Derives the parameter catalog while retaining the original JSON Schema for Pi. */
export function toolParametersFromSchema(
  schema: Record<string, unknown> | undefined,
): ToolParameter[] {
  const properties = schema?.["properties"];
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return [];
  const required = new Set(
    Array.isArray(schema?.["required"])
      ? schema["required"].filter((value): value is string => typeof value === "string")
      : [],
  );
  return Object.entries(properties as Record<string, unknown>).flatMap(([name, value]) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const property = value as Record<string, unknown>;
    return [
      new ToolParameter(
        name,
        typeof property["type"] === "string" ? property["type"] : "unknown",
        typeof property["description"] === "string" ? property["description"] : "",
        required.has(name),
        property["default"],
      ),
    ];
  });
}

/** Pi-native tool registry with Meerkat policy and durable execution tracking. */
export interface ToolExecutionService extends ToolRegistry {
  /** Installs a native extension tool and returns its policy/execution-wrapped Pi definition. */
  registerTool(tool: Tool): RegisteredToolDefinition;
  authorize(toolName: string, input: unknown): Promise<ToolAuthorizationDecision>;
  /** Returns Pi definitions that retain prompt metadata and runtime execution context. */
  createToolDefinitions(): RegisteredToolDefinition[];
}

function parametersToSchema(parameters: readonly ToolParameter[]): Record<string, unknown> {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];
  for (const parameter of parameters) {
    properties[parameter.name] = {
      type: parameter.type,
      description: parameter.description,
      ...(parameter.default === undefined ? {} : { default: parameter.default }),
    };
    if (parameter.required) required.push(parameter.name);
  }
  return { type: "object", properties, required, additionalProperties: false };
}

function isAsyncIterable(value: ReturnType<ToolExecutor>): value is AsyncIterable<ToolResult> {
  return Boolean(value && typeof value === "object" && Symbol.asyncIterator in value);
}
