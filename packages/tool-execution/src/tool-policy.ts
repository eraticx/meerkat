import type {
  AgentPermissionContext,
  AgentToolExecutionContext,
  ToolAuthorizationDecision,
  ToolDescriptor,
  ToolInvocation,
} from "./contracts.js";
import type { AgentToolPermissionCheck, Tool, ToolRegistrationMetadata } from "./contracts.js";
import { getToolRegistrationMetadata } from "./contracts.js";

/** Converts one tool into a stable Pi descriptor without exposing its executor. */
export function describeAgentTool(
  name: string,
  tool: Tool,
  version = "1",
  metadata: ToolRegistrationMetadata | undefined = getToolRegistrationMetadata(tool) ?? undefined,
): ToolDescriptor {
  const permission = metadata?.permission;
  return {
    name,
    version,
    schemaFingerprint: fingerprintToolInput(tool.inputSchema),
    description: tool.description,
    inputSchema: tool.inputSchema,
    capability: permission?.kind ?? "other",
    risk: permission?.kind === "command" ? "high" : metadata?.requiresApproval ? "medium" : "low",
  };
}

/** Builds a deterministic fingerprint without retaining the original input. */
export function fingerprintToolInput(value: unknown): string {
  const serialized = stableJson(value);
  let hash = 14695981039346656037n;
  for (const character of serialized) {
    hash ^= BigInt(character.codePointAt(0) ?? 0);
    hash = (hash * 1099511628211n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

/** Applies the execution-service permission policy to one schema-validated invocation. */
export async function evaluateToolPermission(
  context: AgentPermissionContext,
  metadata: ToolRegistrationMetadata,
  input: unknown,
): Promise<ToolAuthorizationDecision> {
  const permission = metadata.permission;
  if (!permission) {
    return {
      behavior: context.mode === "full-access" || !metadata.requiresApproval ? "allow" : "ask",
    };
  }

  const check = permission.check ? await permission.check(input, context) : null;
  if (check?.behavior === "deny") return decisionFromCheck(check);
  if (context.mode === "full-access") return { behavior: "allow" };
  if (check?.behavior === "allow" || check?.behavior === "ask") return decisionFromCheck(check);
  return { behavior: permission.kind === "command" ? "ask" : "allow" };
}

/** Creates the execution context passed to one Pi AgentTool executor. */
export function toToolExecutionContext(
  invocation: ToolInvocation,
  approved: boolean,
): AgentToolExecutionContext {
  return {
    sessionId: invocation.sessionId,
    toolCallId: invocation.toolCallId,
    permissionMode: invocation.permissionMode,
    ...(approved ? { userApproved: true } : {}),
    ...(invocation.abortSignal ? { abortSignal: invocation.abortSignal } : {}),
  };
}

function decisionFromCheck(check: AgentToolPermissionCheck): ToolAuthorizationDecision {
  if (check.behavior === "passthrough") {
    throw new Error("A passthrough permission check is not a final decision.");
  }
  return {
    behavior: check.behavior,
    ...(check.reason ? { reason: check.reason } : {}),
  };
}

function stableJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  throw new Error("Tool input must be JSON-compatible.");
}
