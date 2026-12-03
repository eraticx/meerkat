import {
  imageRequestSchema,
  imageRequestSummarySchema,
  type ImageRequest,
  type ImageResult,
  type ImageItem,
  type ImageRequestState,
  type ImageResultReference,
} from "./image-generation.js";
import {
  imageBatchInputSchema,
  imageSingleResultSchema,
  type ImageBatchInput,
  type ImageBatchResult,
  type ImageSingleResult,
} from "./image-tools.js";
import {
  TOOL_INPUT_ENTRY_TYPE,
  TOOL_RESULT_ENTRY_TYPE,
  toolEntryIdentitySchema,
  type ToolInvocationStatus,
  type ToolInvocationSummary,
  type ToolEntryIdentity,
} from "./session-runtime.js";
import type { PiSessionEntry } from "./pi-wire-sessions.js";
import type {
  ImageInvocationReference,
  ImageInvocationChildReference,
} from "./image-invocation-reference.js";

/** Reads one nested tool payload by its full original namespace; fork destination Session IDs do not rewrite it. */
export function imageCustomToolBody(
  entry: { type: string; customType?: string; data?: unknown },
  expected: ToolEntryIdentity,
  kind: "input" | "result",
): unknown {
  if (
    entry.type !== "custom" ||
    entry.customType !== (kind === "input" ? TOOL_INPUT_ENTRY_TYPE : TOOL_RESULT_ENTRY_TYPE)
  )
    throw new Error("Image tool body is not a canonical Custom Entry.");
  const actual = toolEntryIdentitySchema.parse(entry.data);
  if (
    actual.sessionId !== expected.sessionId ||
    actual.runId !== expected.runId ||
    actual.invocationId !== expected.invocationId ||
    actual.messageId !== expected.messageId ||
    actual.toolCallId !== expected.toolCallId
  )
    throw new Error("Image tool body call namespace mismatch.");
  return (entry.data as Record<string, unknown>)[kind];
}

/** Extracts nested result details without decoding or cloning the full tool payload a second time. */
export function imageCustomResultDetails(
  entry: { type: string; customType?: string; data?: unknown },
  identity: ToolEntryIdentity,
): unknown {
  const output = imageCustomToolBody(entry, identity, "result");
  return output && typeof output === "object" && !Array.isArray(output) && "details" in output
    ? output.details
    : undefined;
}

/** Verifies a pinned final body's tool identity before selecting root or nested image details. */
export function imageReferencedResultDetails(
  reference: ImageResultReference,
  entry: PiSessionEntry,
  toolCallId: string,
): unknown {
  if (entry.id !== reference.entry.id) throw new Error("Image result reference Entry mismatch.");
  if (reference.format === "image-custom-batch-v1") {
    if (reference.identity.toolCallId !== toolCallId)
      throw new Error("Image result reference call mismatch.");
    return imageCustomResultDetails(entry, reference.identity);
  }
  if (
    entry.type !== "message" ||
    entry.message.role !== "toolResult" ||
    entry.message.toolCallId !== toolCallId ||
    entry.message.toolName !== reference.toolName
  )
    throw new Error("Image result reference tool identity mismatch.");
  return entry.message.details;
}

/** Projects a saved batch into the existing card shape; page identity/style come from the immutable request. */
export function imageBatchCardResult(result: ImageBatchResult, request: ImageRequest): ImageResult {
  return {
    type: "meerkat.image-result.v1",
    originSessionId: result.originSessionId,
    request: imageRequestWithInput(result.input, request),
    prompt: result.input.prompt,
    outcome: result.outcome,
    stopped: result.stopped,
    ...(result.executionSnapshot ? { executionSnapshot: result.executionSnapshot } : {}),
    items: result.items.map(({ childInvocationId, resultEntryId, ...item }) => {
      void childInvocationId;
      void resultEntryId;
      return item;
    }),
  };
}

/** Applies frozen tool parameters without consulting live model defaults or changing the request identity. */
export function imageRequestWithInput(input: ImageBatchInput, request: ImageRequest): ImageRequest {
  const actual: ImageRequest = {
    ...request,
    version: 1,
    operation: input.operation,
    providerId: input.providerId,
    modelId: input.modelId,
    count: input.count,
  };
  if (input.sourceAttachmentId) actual.sourceAttachmentId = input.sourceAttachmentId;
  else delete actual.sourceAttachmentId;
  if (input.aspectRatio) actual.aspectRatio = input.aspectRatio;
  else delete actual.aspectRatio;
  if (input.resolution) actual.resolution = input.resolution;
  else delete actual.resolution;
  return imageRequestSchema.parse(actual);
}

/** Decodes only the selected frozen input, checking its full call namespace before exposing parameters. */
export function imageInvocationInput(
  reference: ImageInvocationReference,
  entry: PiSessionEntry,
): ImageBatchInput {
  const parent = reference.parent;
  if (entry.id !== reference.input.entry.id)
    throw new Error("Image input reference identity mismatch.");
  if (reference.input.kind === "custom")
    return imageBatchInputSchema.parse(customBody(entry, parent, "input"));
  if (
    entry.id !== parent.messageId ||
    entry.type !== "message" ||
    entry.message.role !== "assistant"
  )
    throw new Error("Image input is not its original Assistant.");
  let input: unknown;
  let matched = false;
  for (const block of entry.message.content) {
    if (block.type !== "toolCall" || block.id !== parent.toolCallId) continue;
    if (matched || block.name !== parent.toolName)
      throw new Error("Image input tool declaration is ambiguous.");
    input = block.arguments;
    matched = true;
  }
  if (!matched) throw new Error("Image input tool declaration is missing.");
  return imageBatchInputSchema.parse(input);
}

/** Decodes an exact child's committed output; generic tool failures have no canonical image item. */
export function imageInvocationChildResult(
  reference: ImageInvocationReference,
  child: ImageInvocationChildReference,
  entry: PiSessionEntry,
  input: ImageBatchInput,
): ImageSingleResult | null {
  if (
    !child.result ||
    entry.id !== child.result.id ||
    child.call.parentInvocationId !== reference.parent.id
  )
    throw new Error("Image child reference identity mismatch.");
  const output = customBody(entry, child.call, "result");
  const details =
    output && typeof output === "object" && !Array.isArray(output) && "details" in output
      ? output.details
      : null;
  if (
    !details ||
    typeof details !== "object" ||
    Array.isArray(details) ||
    !("type" in details) ||
    details.type !== "meerkat.image-result.v1" ||
    !("kind" in details) ||
    details.kind !== "single"
  )
    return null;
  const result = imageSingleResultSchema.parse(details);
  const fields = [
    "prompt",
    "operation",
    "providerId",
    "modelId",
    "sourceAttachmentId",
    "aspectRatio",
    "resolution",
  ] as const;
  if (
    result.originSessionId !== reference.parent.sessionId ||
    fields.some((key) => result.input[key] !== input[key])
  )
    throw new Error("Image child output does not match its frozen batch input.");
  return result;
}

/** Uses the real call state when no image output was committed; absent tail calls stay pending. */
export function imageInvocationItem(
  itemIndex: number,
  status: ToolInvocationStatus | null,
  result: ImageSingleResult | null,
): ImageItem {
  if (result) return { ...result.item, itemIndex };
  const state =
    status === null || status === "pending" || status === "waiting_approval"
      ? "pending"
      : status === "running" || status === "waiting_input"
        ? "started"
        : status === "unknown"
          ? "unknown"
          : status === "cancelled"
            ? "not_started"
            : "failed";
  return {
    itemIndex,
    state,
    reasonCode:
      state === "unknown" ? "OUTCOME_UNKNOWN" : state === "not_started" ? "NOT_STARTED" : null,
    images: [],
  };
}

/** Counts observed states; deferred SQL projections may provide the known image count without loading image arrays. */
export function imageItemsSummary(
  plannedItemCount: number,
  items: readonly ImageItem[],
  actualImageCount = items.reduce((count, item) => count + item.images.length, 0),
) {
  const itemCounts = {
    pending: 0,
    started: 0,
    succeeded: 0,
    failed: 0,
    unknown: 0,
    not_started: 0,
  };
  for (const item of items) itemCounts[item.state] += 1;
  return imageRequestSummarySchema.parse({ plannedItemCount, actualImageCount, itemCounts });
}

/** Compares a fully decoded projection with its pinned summary, without comparing or cloning result bodies. */
export function imageItemsMatchSummary(
  planned: number,
  items: readonly ImageItem[],
  expected: ImageRequestState["summary"],
): boolean {
  const actual = imageItemsSummary(planned, items);
  return (
    actual.plannedItemCount === expected.plannedItemCount &&
    actual.actualImageCount === expected.actualImageCount &&
    Object.entries(actual.itemCounts).every(
      ([key, value]) => expected.itemCounts[key as keyof typeof actual.itemCounts] === value,
    )
  );
}

function customBody(
  entry: PiSessionEntry,
  call: ToolInvocationSummary,
  kind: "input" | "result",
): unknown {
  if (!call.runId) throw new Error("Image invocation has no original Run identity.");
  return imageCustomToolBody(
    entry,
    {
      version: 1,
      sessionId: call.sessionId,
      runId: call.runId,
      invocationId: call.id,
      messageId: call.messageId,
      toolCallId: call.toolCallId,
    },
    kind,
  );
}
