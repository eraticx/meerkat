import type { AgentToolResult, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";

import type {
  AgentPermissionContext,
  ToolExecutionService,
  ToolInvocation,
  ToolCallIdentity,
  RegisteredToolDefinition,
  ToolSet,
  Tool,
} from "./contracts.js";
import { toToolExecutionContext } from "./tool-policy.js";
import { DefaultToolRegistry } from "./registry.js";
import { evaluateToolPermission } from "./tool-policy.js";

export class ToolExecutionValidationError extends Error {}

export interface CreateToolExecutionServiceOptions {
  readonly sessionId: string;
  readonly workspaceScope?: string;
  readonly permissionContext: AgentPermissionContext;
  /** Backend commits the dispatch gate; failure must prevent the executor from starting. */
  readonly beforeExecute: (invocation: ToolInvocation, tool: Tool) => void;
  /** Host-owned cancellation and child draining, without exposing Pi lifecycle to this package. */
  readonly execute: (
    invocation: ToolInvocation,
    action: (signal: AbortSignal | undefined) => Promise<AgentToolResult<unknown>>,
  ) => Promise<AgentToolResult<unknown>>;
  /** Guards nested runtime calls without importing Backend or Pi Session lifecycle code. */
  readonly runtimeContext: (toolCallId: string, context: unknown) => unknown;
  /** Host resolves direct and nested calls to their durable originating assistant message. */
  readonly resolveToolCallIdentity: (toolCallId: string) => ToolCallIdentity;
  readonly wasApproved?: (toolCallId: string) => boolean;
  /** Revokes live permits when an extension replaces a concrete registration. */
  readonly onToolRegistered?: (toolName: string) => void;
  readonly defaultToolVersion?: string;
  readonly toolVersions?: Readonly<Record<string, string>>;
}

/** Applies policy and the Backend's durable dispatch gate; native appends own final outcomes. */
export class DefaultToolExecutionService implements ToolExecutionService {
  private readonly registry: DefaultToolRegistry;

  public constructor(
    definitions: ToolSet,
    private readonly options: CreateToolExecutionServiceOptions,
  ) {
    this.registry = new DefaultToolRegistry(definitions, {
      ...(options.defaultToolVersion ? { defaultToolVersion: options.defaultToolVersion } : {}),
      ...(options.toolVersions ? { toolVersions: options.toolVersions } : {}),
    });
  }

  public listDescriptors() {
    return this.registry.listDescriptors();
  }

  public getTool(toolName: string) {
    return this.registry.getTool(toolName);
  }

  public getDescriptor(toolName: string) {
    return this.registry.getDescriptor(toolName);
  }

  public getRegistrationMetadata(toolName: string) {
    return this.registry.getRegistrationMetadata(toolName);
  }

  /** Evaluates policy after Pi has validated the tool arguments. */
  public async authorize(toolName: string, input: unknown) {
    const tool = this.registry.getTool(toolName);
    if (!tool) return { behavior: "deny" as const, reason: `Unknown tool: ${toolName}` };
    return evaluateToolPermission(
      this.options.permissionContext,
      this.registry.getRegistrationMetadata(toolName) ?? {},
      input,
    );
  }

  /** Registers or replaces an extension tool; pending executions retain their original registration. */
  public registerTool(tool: Tool): RegisteredToolDefinition {
    this.registry.registerTool(tool);
    this.options.onToolRegistered?.(tool.name);
    return this.createToolDefinition(tool.name);
  }

  /** Returns Pi definitions that add policy/execution handling without discarding native metadata. */
  public createToolDefinitions(): RegisteredToolDefinition[] {
    return this.registry
      .listDescriptors()
      .map((descriptor) => this.createToolDefinition(descriptor.name));
  }

  private createToolDefinition(name: string): RegisteredToolDefinition {
    const tool = this.registry.getTool(name);
    if (!tool) throw new ToolExecutionValidationError(`Unknown tool: ${name}`);
    return {
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: tool.parameters,
      ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
      ...(tool.promptSnippet ? { promptSnippet: tool.promptSnippet } : {}),
      ...(tool.promptGuidelines ? { promptGuidelines: [...tool.promptGuidelines] } : {}),
      ...(tool.constrainedSampling ? { constrainedSampling: tool.constrainedSampling } : {}),
      ...(tool.prepareArguments ? { prepareArguments: tool.prepareArguments } : {}),
      ...(tool.executionMode ? { executionMode: tool.executionMode } : {}),
      execute: (toolCallId, input, signal, onUpdate, runtimeContext) =>
        this.execute(
          {
            sessionId: this.options.sessionId,
            ...this.options.resolveToolCallIdentity(toolCallId),
            toolCallId,
            toolName: tool.name,
            input,
            permissionMode: this.options.permissionContext.mode,
            ...(this.options.workspaceScope ? { workspaceScope: this.options.workspaceScope } : {}),
            ...(signal ? { abortSignal: signal } : {}),
          },
          tool,
          onUpdate,
          runtimeContext,
        ),
    };
  }

  private async execute(
    invocation: ToolInvocation,
    tool: Tool,
    onUpdate?: AgentToolUpdateCallback<unknown>,
    runtimeContext?: unknown,
  ): Promise<AgentToolResult<unknown>> {
    if (!tool.hasExecutor) {
      throw new ToolExecutionValidationError(`工具 ${invocation.toolName} 没有执行器。`);
    }

    const decision = await this.authorize(invocation.toolName, invocation.input);
    const approved = this.options.wasApproved?.(invocation.toolCallId) ?? false;
    if (decision.behavior === "deny" || (decision.behavior === "ask" && !approved))
      throw new ToolExecutionValidationError(decision.reason ?? "工具执行权限已失效。");
    this.options.beforeExecute(invocation, tool);
    return this.options.execute(invocation, (signal) =>
      tool.executeRegistered(
        invocation.input,
        {
          ...toToolExecutionContext(invocation, approved),
          ...(signal ? { abortSignal: signal } : {}),
        },
        onUpdate,
        this.options.runtimeContext(invocation.toolCallId, runtimeContext),
      ),
    );
  }
}

export function createToolExecutionService(
  definitions: ToolSet,
  options: CreateToolExecutionServiceOptions,
): DefaultToolExecutionService {
  return new DefaultToolExecutionService(definitions, options);
}
