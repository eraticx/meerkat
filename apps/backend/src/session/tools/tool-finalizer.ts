import type { Agent, AfterToolCallResult } from "@earendil-works/pi-agent-core";

import { piJsonValueSchema } from "@meerkat/protocol";
import type { ToolExecutionService, ToolResultMaterial } from "@meerkat/tool-execution";

/**
 * Captures native MCP output in durable details after Pi's result hooks and image finalization.
 * @param agent - Session-scoped Agent whose existing finalizer runs first.
 * @param execution - Tool registry used to preserve MCP structured output.
 * @param onFinalized - Called after result normalization; native append commits the durable outcome.
 * @param captureResult - Converts images to references without mutating live structured output.
 * @param onFailure - Fences the Host when Pi would otherwise swallow a failed persistence boundary.
 * @throws When attachment capture or execution-state recording fails.
 */
export function installToolResultFinalizer(
  agent: Agent,
  execution: ToolExecutionService,
  onFinalized: (toolCallId: string) => void,
  captureResult: (toolCallId: string, result: ToolResultMaterial) => ToolResultMaterial,
  onFailure: (toolCallId: string, error: unknown) => never,
): void {
  const piFinalizer = agent.afterToolCall;
  agent.afterToolCall = async (context, signal): Promise<AfterToolCallResult> => {
    let piOverride: AfterToolCallResult | undefined;
    try {
      piOverride = await piFinalizer?.(context, signal);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      piOverride = {
        content: [{ type: "text", text: message }],
        details: {},
        isError: true,
      };
    }

    const terminate = piOverride?.terminate ?? context.result.terminate;
    // Pi drops structured output when content is replaced unless it is returned explicitly.
    const structuredContent =
      piOverride?.structuredContent !== undefined
        ? piOverride.structuredContent
        : piOverride?.content !== undefined
          ? undefined
          : context.result.structuredContent;
    let result: ToolResultMaterial;
    try {
      result = captureResult(
        context.toolCall.id,
        preserveMcpToolResult(
          execution,
          context.toolCall.name,
          {
            content: piOverride?.content ?? context.result.content ?? [],
            details: piOverride?.details ?? context.result.details,
            usage: piOverride?.usage ?? context.result.usage,
            isError: piOverride?.isError ?? context.isError,
          },
          structuredContent,
        ),
      );
      onFinalized(context.toolCall.id);
    } catch (error) {
      return onFailure(context.toolCall.id, error);
    }
    return {
      content: result.content,
      ...(result.details === undefined ? {} : { details: result.details }),
      ...(result.usage ? { usage: result.usage } : {}),
      ...(structuredContent === undefined ? {} : { structuredContent }),
      ...(terminate === undefined ? {} : { terminate }),
      isError: result.isError,
    };
  };
}

/** Preserves final MCP structured output in Pi details without changing live values. */
export function preserveMcpToolResult(
  execution: ToolExecutionService,
  toolName: string,
  result: ToolResultMaterial,
  structuredContent: unknown,
): ToolResultMaterial {
  return structuredContent !== undefined &&
    execution.getRegistrationMetadata(toolName)?.resultSource === "mcp"
    ? { ...result, details: withMcpResult(result.details, structuredContent) }
    : result;
}

/** Copies the effective MCP result into Pi's legal details field; live schema values stay intact. */
function withMcpResult(details: unknown, structuredContent: unknown): unknown {
  const metadata =
    details && typeof details === "object" && !Array.isArray(details)
      ? details
      : details === undefined
        ? {}
        : { originalDetails: details };
  return {
    ...metadata,
    meerkatMcpResult: {
      version: 1,
      result: structuredClone(piJsonValueSchema.parse(structuredContent)),
    },
  };
}
