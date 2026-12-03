import {
  imageBatchInputSchema,
  imageBatchResultSchema,
  imageSingleResultSchema,
  imageInvocationItem,
  type ImageBatchInput,
  type ImageBatchResult,
  type ImageSingleResult,
  type ImageItem,
  type ToolInvocationSummary,
} from "@meerkat/protocol";
import type { SessionRuntimeStorage } from "../session/runtime/runtime-storage.js";
import {
  invocationColumns,
  invocationFromRow,
  inconsistent,
  type RuntimeRow,
} from "../session/runtime/runtime-sql.js";

export { imageBatchCardResult, imageRequestWithInput } from "@meerkat/protocol";

export interface ImageInvocationChild {
  call: ToolInvocationSummary;
  result: ImageSingleResult | null;
  resultEntryId: string | null;
}
export interface ImageInvocationState {
  call: ToolInvocationSummary;
  input: ImageBatchInput;
  result: ImageBatchResult | null;
  children: ImageInvocationChild[];
}

/** Reads only the bounded call metadata, preserving tool.created.seq order for both views and recovery. */
export function readImageInvocationCalls(
  storage: SessionRuntimeStorage,
  sessionId: string,
  id: string,
) {
  const call = storage.getInvocation(sessionId, id);
  if (!call || call.toolName !== "generate_images" || call.runId === null) return null;
  const rows = storage.sql
    .statement(
      `SELECT ${invocationColumns("child")} FROM tool_invocation child JOIN run_event created
    ON created.session_id = child.session_id AND created.tool_invocation_id = child.id
      AND created.type = 'tool.created'
    WHERE child.parent_invocation_id = ? AND child.session_id = ? AND child.run_id = ? ORDER BY created.seq LIMIT 5`,
    )
    .all(id, sessionId, call.runId) as RuntimeRow[];
  const childCalls = rows.map(invocationFromRow);
  if (
    childCalls.length > 4 ||
    childCalls.some(
      (child) => child.toolName !== "generate_image" || child.messageId !== call.messageId,
    )
  )
    throw inconsistent("图片批次包含不匹配的子调用。");
  return { call, children: childCalls };
}

/** Resolves complete saved bodies for execution/recovery; public presentation can use invocation-view instead. */
export function readImageInvocationState(
  storage: SessionRuntimeStorage,
  sessionId: string,
  id: string,
): ImageInvocationState | null {
  const calls = readImageInvocationCalls(storage, sessionId, id);
  if (!calls) return null;
  const { call, children: childCalls } = calls;
  const bodies = storage.queries.invocationBodies(sessionId, [call, ...childCalls]);
  const parent = bodies.get(id);
  if (!parent) throw inconsistent("图片父调用正文缺失。");
  const input = imageBatchInputSchema.safeParse(parent.detail.input);
  if (!input.success) {
    if (call.startedAt !== null) throw inconsistent("已分发图片调用缺少固定实际输入。");
    return null;
  }
  if (childCalls.length > input.data.count) throw inconsistent("图片子调用数量超出固定计划。");
  const final = imageBatchResultSchema.safeParse(details(parent.detail.result));
  const children = childCalls.map((child) => {
    const output = bodies.get(child.id);
    if (!output) throw inconsistent("图片子调用正文缺失。");
    const parsed = imageSingleResultSchema.safeParse(details(output.detail.result));
    return {
      call: child,
      result: parsed.success ? parsed.data : null,
      resultEntryId: output.resultEntryId,
    };
  });
  return { call, input: input.data, result: final.success ? final.data : null, children };
}

/** Derives transient progress from actual rows and committed child results, never from a checkpoint. */
export function imageInvocationItems(state: ImageInvocationState): ImageItem[] {
  return Array.from({ length: state.input.count }, (_, itemIndex) => {
    const child = state.children[itemIndex];
    return imageInvocationItem(itemIndex, child?.call.status ?? null, child?.result ?? null);
  });
}

function details(value: unknown): unknown {
  return value && typeof value === "object" && !Array.isArray(value) && "details" in value
    ? value.details
    : null;
}
