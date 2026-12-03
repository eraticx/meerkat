import type { ImageRequest, ImageRequestState } from "@meerkat/protocol";

/** 从当前分支历史创建新身份；失败项重试只包含明确失败且没有图片的项。 */
export function regenerationRequest(
  state: ImageRequestState,
  retry: boolean,
  useDefaultAspectRatio = false,
): ImageRequest | null {
  if (!state.result || !state.onCurrentBranch || (useDefaultAspectRatio && !retry)) return null;
  const original = state.result.request;
  const failed = state.result.items
    .filter((item) => item.state === "failed" && !item.images.length)
    .map((item) => item.itemIndex);
  if (retry && !failed.length) return null;
  const request: ImageRequest = {
    ...original,
    requestId: crypto.randomUUID().replaceAll("-", ""),
    count: retry ? failed.length : state.result.request.count,
    originalRequestId: state.requestId,
    retryItemIndices: retry ? failed : undefined,
    replacesUserEntryId: undefined,
  };
  if (useDefaultAspectRatio) delete request.aspectRatio;
  return request;
}

/** 图片消息替换保留原模型、参数及来源，移除旧重试关联，始终创建新身份。 */
export function replacementImageRequest(state: ImageRequestState): ImageRequest | null {
  const original = state.request ?? state.result?.request;
  if (!original || !state.userEntryId || !state.onCurrentBranch) return null;
  return {
    ...original,
    requestId: crypto.randomUUID().replaceAll("-", ""),
    replacesUserEntryId: state.userEntryId,
    originalRequestId: undefined,
    retryItemIndices: undefined,
  };
}
