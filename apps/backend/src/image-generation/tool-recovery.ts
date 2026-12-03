import {
  imageSingleInputSchema,
  imageSingleResultSchema,
  type ToolInvocationSummary,
  type ImageBatchItem,
} from "@meerkat/protocol";
import type { ToolResultMaterial } from "@meerkat/tool-execution";
import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";
import { inconsistent } from "../session/runtime/runtime-sql.js";
import { aggregateImageBatch, imageToolResultMaterial } from "./tool-result.js";
import { readImageInvocationState } from "./invocation-state.js";

/** Reconstructs only saved image facts; no page request, current model configuration or executor is used. */
export function recoverImageToolCall(
  storage: SessionRuntimeStorage,
  call: ToolInvocationSummary,
):
  | {
      material: ToolResultMaterial;
      status: "succeeded" | "failed" | "cancelled" | "unknown";
    }
  | undefined {
  if (call.toolName !== "generate_images" && call.toolName !== "generate_image") return undefined;
  const stopped = storage.getRun(call.sessionId, call.runId ?? "")?.status === "cancelling";
  if (call.toolName === "generate_image") {
    const detail = storage.queries.invocationDetail(call.sessionId, call.id);
    const input = imageSingleInputSchema.safeParse(detail.input);
    if (!input.success) {
      if (call.startedAt !== null) throw inconsistent("中断的图片调用缺少固定输入。");
      return undefined;
    }
    const unknown = call.startedAt !== null;
    const result = imageSingleResultSchema.parse({
      type: "meerkat.image-result.v1",
      kind: "single",
      originSessionId: call.sessionId,
      input: input.data,
      executionSnapshot: null,
      stopped,
      outcome: unknown ? "unknown" : "not_started",
      item: {
        itemIndex: 0,
        state: unknown ? "unknown" : "not_started",
        reasonCode: unknown ? "OUTCOME_UNKNOWN" : "NOT_STARTED",
        images: [],
      },
    });
    return { material: imageToolResultMaterial(result), status: unknown ? "unknown" : "cancelled" };
  }
  const state = readImageInvocationState(storage, call.sessionId, call.id);
  if (!state) return undefined;
  const items: ImageBatchItem[] = state.children.map((child, itemIndex) => {
    if (child.call.finishedAt === null || !child.resultEntryId)
      throw inconsistent("图片父恢复前，子结果尚未完成提交。");
    return {
      ...(child.result?.item ?? {
        state:
          child.call.status === "unknown"
            ? ("unknown" as const)
            : child.call.status === "cancelled"
              ? ("not_started" as const)
              : ("failed" as const),
        reasonCode:
          child.call.status === "unknown" ? ("OUTCOME_UNKNOWN" as const) : ("NOT_STARTED" as const),
        images: [],
      }),
      itemIndex,
      childInvocationId: child.call.id,
      resultEntryId: child.resultEntryId,
    };
  });
  const snapshot =
    state.children.find((child) => child.result?.executionSnapshot)?.result?.executionSnapshot ??
    null;
  const material = imageToolResultMaterial(
    aggregateImageBatch(call.sessionId, state.input, items, snapshot, stopped),
  );
  return {
    material,
    status: material.isError ? (state.children.length ? "failed" : "cancelled") : "succeeded",
  };
}
