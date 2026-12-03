import type { ImageRequestState } from "@meerkat/protocol";

/** Merges page/live image windows by durable request identity; unrelated loaded cards remain available. */
export function mergeImageRequests(
  current: readonly ImageRequestState[],
  updates: readonly ImageRequestState[],
): readonly ImageRequestState[] {
  if (!updates.length) return current;
  const key = (request: ImageRequestState) =>
    JSON.stringify([request.originSessionId, request.requestId]);
  const requests = new Map(current.map((request) => [key(request), request]));
  for (const request of updates) {
    if (request.onCurrentBranch || request.acceptance === "receiving")
      requests.set(key(request), request);
    else requests.delete(key(request));
  }
  return [...requests.values()];
}
