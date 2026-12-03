import {
  imageModelsResponseSchema,
  imageAcceptanceSchema,
  imageRequestResponseSchema,
  imageBatchResultSchema,
  imageBatchCardResult,
  imageReferencedResultDetails,
  promptSessionRequestSchema,
  replaceSessionMessageRequestSchema,
  type ImageRequest,
  type ImageAcceptance,
  type ImageRequestState,
  type ImageModelCapability,
} from "@meerkat/protocol";
import { request, MeerkatApiError } from "./connection.js";
import { getReferencedSessionEntry } from "./session-entry-reader.js";

/** Reads the enabled Pi image catalog and parameter limits without exposing credentials. */
export async function listImageModels(signal?: AbortSignal): Promise<ImageModelCapability[]> {
  const response = await request("/api/image-models", signal ? { signal } : undefined);
  return imageModelsResponseSchema.parse(await response.json()).models;
}

/** Sends one explicit image request; never automatically repeats a POST after transport failure. */
export async function submitImageRequest(
  sessionId: string,
  message: string,
  imageRequest: ImageRequest,
  attachmentIds: string[] = [],
): Promise<ImageAcceptance> {
  const replacing = imageRequest.replacesUserEntryId;
  const body = replacing
    ? replaceSessionMessageRequestSchema.parse({ entryId: replacing, message, imageRequest })
    : promptSessionRequestSchema.parse({ message, imageRequest, attachmentIds });
  const response = await request(
    `/api/sessions/${encodeURIComponent(sessionId)}/${replacing ? "replace" : "prompt"}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  );
  if (response.status !== 202)
    throw new MeerkatApiError("INTERNAL_ERROR", "Backend 未返回图片请求接受回执。");
  return imageAcceptanceSchema.parse(await response.json());
}

/** Reads receipt/status without hydrating deferred results; complete details use resolveImageRequestResult(). */
export async function getImageRequest(
  sessionId: string,
  requestId: string,
  signal?: AbortSignal,
): Promise<ImageRequestState> {
  const response = await request(
    `/api/sessions/${encodeURIComponent(sessionId)}/image-requests/${encodeURIComponent(requestId)}`,
    signal ? { signal } : undefined,
  );
  const state = imageRequestResponseSchema.parse(await response.json()).request;
  if (state.requestId !== requestId) throw new Error("Image request response identity mismatch.");
  return state;
}

/**
 * Resolves the immutable final result in the destination Session, including fork-inherited history.
 * Returns inline views unchanged; rejects cancellation or identity/count mismatches. Callers own view-generation checks.
 */
export async function resolveImageRequestResult(
  sessionId: string,
  state: ImageRequestState,
  signal?: AbortSignal,
): Promise<ImageRequestState> {
  signal?.throwIfAborted();
  const reference = state.resultReference;
  if (!reference) return state;
  if (
    reference.entry.sessionId !== sessionId ||
    state.toolResultEntryId !== reference.entry.id ||
    !state.toolCallId ||
    !state.request ||
    state.request.requestId !== state.requestId
  )
    throw new Error("Image result reference scope mismatch.");
  const entry = await getReferencedSessionEntry(reference.entry, signal);
  const details = imageReferencedResultDetails(reference, entry, state.toolCallId);
  const result = imageBatchCardResult(imageBatchResultSchema.parse(details), state.request);
  if (
    result.originSessionId !== state.originSessionId ||
    result.request.requestId !== state.requestId
  )
    throw new Error("Image result reference request identity mismatch.");
  const counts = { pending: 0, started: 0, succeeded: 0, failed: 0, unknown: 0, not_started: 0 };
  let images = 0;
  for (const item of result.items) {
    counts[item.state] += 1;
    images += item.images.length;
  }
  if (
    result.request.count !== state.summary.plannedItemCount ||
    images !== state.summary.actualImageCount ||
    Object.entries(counts).some(
      ([key, count]) => state.summary.itemCounts[key as keyof typeof counts] !== count,
    )
  )
    throw new Error("Image result reference summary mismatch.");
  signal?.throwIfAborted();
  const { resultReference: resolvedReference, ...view } = state;
  void resolvedReference;
  return { ...view, request: result.request, result, items: result.items };
}
