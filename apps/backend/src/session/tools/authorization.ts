import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { AsyncLocalStorage } from "node:async_hooks";

import type { ToolExecutionService } from "@meerkat/tool-execution";
import type { SessionToolCalls } from "./tool-call-identity.js";
import type { SessionToolLifecycle } from "./tool-lifecycle.js";
import type { SessionUiBridge } from "../host/ui-bridge.js";

/** Creates the Pi hook that applies Meerkat tool policy and process-local approval. */
export function createAuthorizationExtension(
  execution: ToolExecutionService,
  approved: Set<string>,
  calls: SessionToolCalls,
  tools: SessionToolLifecycle,
  permissionContext: () => string,
  ui: SessionUiBridge,
  prepare: (toolCallId: string, toolName: string, input: unknown, action: () => void) => void,
  assertContext: () => void,
): InlineExtension {
  return {
    name: "meerkat-authorization",
    hidden: true,
    factory: (pi) => {
      pi.on("tool_call", async (event, context) => {
        calls.remember(event.toolCallId, event.parentToolCallId);
        calls.throwIfFailed(event.toolCallId);
        try {
          assertContext();
        } catch {
          return { block: true, reason: "工具配置或工作目录授权已变化，请重新发起请求。" };
        }
        prepare(event.toolCallId, event.toolName, event.input, () =>
          tools.prepare(
            event.toolCallId,
            event.toolName,
            event.input,
            execution.getTool(event.toolName),
            permissionContext(),
          ),
        );
        const decision = await execution.authorize(event.toolName, event.input);
        try {
          assertContext();
        } catch {
          return { block: true, reason: "工具配置或工作目录授权已变化，请重新发起请求。" };
        }
        if (decision.behavior === "deny") {
          return { block: true, reason: decision.reason ?? "Tool execution was denied." };
        }
        if (decision.behavior === "ask") {
          const approval = tools.requestApproval(event.toolCallId);
          const confirmed = await ui.confirmApproval(
            approval,
            approvalMessage(event.toolName, event.input, decision.reason),
            context.signal ? { signal: context.signal } : undefined,
            AsyncLocalStorage.bind((accepted, cancelled) => {
              let valid = true;
              try {
                assertContext();
              } catch {
                valid = false;
              }
              const result = tools.resolveApproval(
                event.toolCallId,
                accepted,
                valid ? execution.getTool(event.toolName) : null,
                permissionContext(),
                cancelled,
              );
              return valid && !cancelled && result.status === "approved";
            }),
          );
          if (!confirmed) return { block: true, reason: "Tool execution was not approved." };
          approved.add(event.toolCallId);
        }
        return undefined;
      });
    },
  };
}

/** Builds the approval detail, including the exact command for bash invocations. */
function approvalMessage(toolName: string, input: unknown, reason: string | undefined): string {
  const message = reason ?? "该工具需要你的确认。";
  if (toolName !== "bash" || !isRecord(input) || typeof input["command"] !== "string") {
    return message;
  }
  return `${message}\n\n命令：\n${input["command"]}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
