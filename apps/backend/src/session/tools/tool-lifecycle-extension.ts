import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import type { ToolExecutionService, ToolResultMaterial } from "@meerkat/tool-execution";
import type { SessionAttachmentStorage } from "../host/attachment-storage.js";
import type { SessionToolCalls } from "./tool-call-identity.js";
import type { SessionToolLifecycle } from "./tool-lifecycle.js";
import { preserveMcpToolResult } from "./tool-finalizer.js";

/** Captures real child calls and normalized child results before ctx.executeTool() can return. */
export function createToolLifecycleExtension(
  execution: ToolExecutionService,
  calls: SessionToolCalls,
  tools: SessionToolLifecycle,
  approved: Set<string>,
  attachments: SessionAttachmentStorage,
  finalize: (toolCallId: string, result: ToolResultMaterial) => ToolResultMaterial,
): InlineExtension {
  return {
    name: "meerkat-tool-lifecycle",
    hidden: true,
    factory: (pi) => {
      pi.on("tool_execution_start", (event) => {
        try {
          calls.remember(event.toolCallId, event.parentToolCallId);
          calls.throwIfFailed(event.toolCallId);
          if (event.parentToolCallId)
            tools.declareChild(
              event.toolCallId,
              event.toolName,
              event.parentToolCallId,
              event.args,
            );
        } catch (error) {
          try {
            calls.fail(event.parentToolCallId ?? event.toolCallId);
          } finally {
            tools.fail(error);
          }
        }
      });
      pi.on("tool_execution_end", (event) => {
        if (!event.parentToolCallId) return;
        try {
          const result = attachments.captureToolResult(
            finalize(
              event.toolCallId,
              preserveMcpToolResult(
                execution,
                event.toolName,
                {
                  content: event.result.content,
                  details: event.result.details,
                  usage: event.result.usage,
                  isError: event.isError,
                  ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
                },
                event.result.structuredContent,
              ),
            ),
          );
          tools.finishChild(event.toolCallId, result, (identity, final) =>
            attachments.appendChildResult(identity, final),
          );
        } catch (error) {
          // Pi catches notification errors; the root's await boundary must still reject.
          try {
            calls.fail(event.toolCallId);
          } finally {
            tools.fail(error);
          }
        } finally {
          approved.delete(event.toolCallId);
          calls.finish(event.toolCallId);
        }
      });
      pi.on("agent_settled", () => calls.clear());
    },
  };
}
