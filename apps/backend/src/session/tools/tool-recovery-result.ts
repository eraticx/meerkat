import type { ToolInvocationSummary, ToolInvocationStatus } from "@meerkat/protocol";
import type { ToolResultMaterial } from "@meerkat/tool-execution";
import type { SessionRuntimeStorage } from "../runtime/runtime-storage.js";
import { recoverImageToolCall } from "../../image-generation/tool-recovery.js";

/** Produces conservative recovery facts from stored dispatch/results; never re-enters an executor. */
export function recoverToolResult(
  storage: SessionRuntimeStorage,
  stored: ToolInvocationSummary,
): {
  status: ToolInvocationStatus;
  material: ToolResultMaterial;
} {
  const image = recoverImageToolCall(storage, stored);
  if (image) return image;
  const unknown = stored.startedAt !== null && stored.toolName !== "request_user_input";
  return {
    status: unknown ? "unknown" : "cancelled",
    material: {
      content: [
        {
          type: "text",
          text: unknown
            ? "工具执行已中断，外部结果未知；请核实实际状态，不能自动重放。"
            : "工具尚未执行或本地交互已取消。",
        },
      ],
      details: { meerkatRecovery: { version: 1, outcome: unknown ? "unknown" : "not_started" } },
      isError: true,
    },
  };
}
