import type {
  Tool,
  ToolRegistry,
  ToolSet,
  ToolDescriptor,
  ToolRegistrationMetadata,
} from "./contracts.js";
import { getToolRegistrationMetadata } from "./contracts.js";

import { describeAgentTool } from "./tool-policy.js";

/** Options for the Session-scoped Pi tool registry implementation. */
export interface DefaultToolRegistryOptions {
  readonly defaultToolVersion?: string;
  readonly toolVersions?: Readonly<Record<string, string>>;
  readonly onDescriptorRegistered?: (descriptor: ToolDescriptor) => void;
}

/** Stores Pi tools and descriptors, including replacements registered by native extensions. */
export class DefaultToolRegistry implements ToolRegistry {
  private readonly descriptors = new Map<string, ToolDescriptor>();
  private readonly tools = new Map<string, Tool>();
  private readonly metadata = new Map<string, ToolRegistrationMetadata>();

  public constructor(
    definitions: ToolSet,
    private readonly options: DefaultToolRegistryOptions = {},
  ) {
    this.registerTools(definitions);
  }

  /** @returns Stable, sorted descriptors for the current Session. */
  public listDescriptors(): readonly ToolDescriptor[] {
    return [...this.descriptors.values()].sort(compareDescriptors);
  }

  /** Installs or replaces one native tool while refreshing its policy and schema fingerprint. */
  public registerTool(tool: Tool): void {
    const name = tool.name;
    const metadata = getToolRegistrationMetadata(tool) ?? {};
    const descriptor = describeAgentTool(
      name,
      tool,
      this.options.toolVersions?.[name] ?? this.options.defaultToolVersion,
      metadata,
    );
    this.tools.set(name, tool);
    this.descriptors.set(name, descriptor);
    this.metadata.set(name, metadata);
    this.options.onDescriptorRegistered?.(descriptor);
  }

  /** Registers the initial Tool set supplied before Pi Session creation. */
  private registerTools(definitions: ToolSet): void {
    for (const [name, tool] of Object.entries(definitions)) {
      if (tool.name !== name) {
        throw new Error(`工具定义键 ${name} 与工具名称 ${tool.name} 不一致。`);
      }
      this.registerTool(tool);
    }
  }

  /** @param toolName - Model-visible tool name. @returns Registered Tool or null. */
  public getTool(toolName: string): Tool | null {
    return this.tools.get(toolName) ?? null;
  }

  /** @param toolName - Model-visible tool name. @returns Descriptor or null. */
  public getDescriptor(toolName: string): ToolDescriptor | null {
    return this.descriptors.get(toolName) ?? null;
  }

  /** @param toolName - Model-visible tool name. @returns Registered policy metadata, or null. */
  public getRegistrationMetadata(toolName: string): ToolRegistrationMetadata | null {
    return this.metadata.get(toolName) ?? null;
  }
}

function compareDescriptors(left: ToolDescriptor, right: ToolDescriptor): number {
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}
