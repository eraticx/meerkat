import { getImageProviderAdapter } from "@meerkat/model-providers";
import type { ImageExecutionSnapshot, ImageRequest, ImageResult } from "@meerkat/protocol";
import { ApiServiceError } from "../server/errors.js";

/**
 * 校验历史执行的协议与有效输出规格，防止服务商配置变更重解释历史操作。
 * @param original - 原执行结果，必须包含实际执行快照。
 * @param request - 新身份的重试或消息替换参数，来源等业务参数由接收层另行校验。
 * @param actual - 当前配置实际会使用的协议及输出选项。
 * @throws {ApiServiceError} 无法保持历史含义时要求新建请求，不自动切换接口。
 */
export function assertImageHistoryExecution(
  original: ImageResult,
  request: ImageRequest,
  actual: ImageExecutionSnapshot,
): void {
  const expected = original.executionSnapshot;
  if (!expected) throw new ApiServiceError("INVALID_REQUEST", "图片记录缺少执行快照，请新建请求。");
  const defaultRatioRetry = Boolean(
    request.retryItemIndices &&
    request.aspectRatio === undefined &&
    original.request.aspectRatio !== undefined,
  );
  const output = defaultRatioRetry
    ? getImageProviderAdapter(expected.provider).defaultAspectRatioOptions(expected.outputOptions)
    : expected.outputOptions;
  if (
    expected.provider !== actual.provider ||
    expected.protocol !== actual.protocol ||
    expected.profileId !== actual.profileId ||
    output.size !== actual.outputOptions.size ||
    output.ratio !== actual.outputOptions.ratio
  )
    throw new ApiServiceError(
      "INVALID_REQUEST",
      "当前配置无法保持原图片请求的协议和输出规格，请新建请求。",
    );
}
