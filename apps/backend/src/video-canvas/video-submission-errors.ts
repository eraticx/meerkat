import type { VideoProviderError } from "@meerkat/model-providers";

/** 按状态和错误码判定提交结果；上游消息只补充执行历史，不参与是否已创建的判断。 */
export function videoSubmissionFailure(
  error: VideoProviderError | undefined,
  receivedReceipt: boolean,
) {
  const rejection = definiteVideoSubmissionFailure(error);
  const summary = rejection ?? unconfirmedVideoSubmission(error, receivedReceipt);
  const detail = error?.response?.providerErrorMessage;
  const text = detail ? `${summary} ${detail}` : summary;
  // 执行消息上限为 300 个 UTF-16 码元；截断时避免保留半个代理对。
  const message =
    text.length <= 300 ? text : `${text.slice(0, 299).replace(/[\uD800-\uDBFF]$/u, "")}…`;
  return rejection
    ? ({ status: "failed", code: "CALL_FAILED", message } as const)
    : ({ status: "unknown", code: "OUTCOME_UNKNOWN", message } as const);
}

/** 识别上游明确拒绝且未创建任务的创建错误，返回可展示的失败原因。 */
function definiteVideoSubmissionFailure(error: VideoProviderError | undefined): string | undefined {
  const status = error?.httpStatus;
  const providerCode = error?.response?.providerErrorCode;
  if (
    error?.code === "HTTP_ERROR" &&
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    status !== 408
  ) {
    if (status === 404) return "视频创建接口返回 HTTP 404。请核对服务商、Base URL 和接口模型 ID。";
    return providerCode
      ? `视频服务拒绝创建任务（HTTP ${status}，${providerCode}）。`
      : `视频服务拒绝创建任务（HTTP ${status}）。`;
  }
  if (error?.code === "INVALID_RESPONSE" && error.response?.reason === "provider_error") {
    return definiteProviderRejectionMessage(providerCode);
  }
  return undefined;
}

/** 映射上游在响应中明确拒绝任务的常见业务错误码；未知错误码保持“结果未知”。 */
function definiteProviderRejectionMessage(code: string | undefined): string | undefined {
  switch (code) {
    case "1002":
    case "2045":
    case "rate_limit_error":
    case "rate_limit_exceeded":
      return `视频服务触发频率限制（错误码 ${code}），请稍后重试。`;
    case "1004":
    case "2049":
    case "authentication_error":
    case "invalid_api_key":
      return `视频服务鉴权失败（错误码 ${code}），请检查 API Key 是否有效。`;
    case "1008":
    case "2056":
    case "2061":
    case "insufficient_quota":
    case "insufficient_balance_error":
      return `视频服务账户余额或配额不足（错误码 ${code}），请检查账号状态或模型权限。`;
    case "1026":
    case "1027":
    case "content_policy_violation":
      return `提示词或参考内容触发安全审核（错误码 ${code}），请调整后重试。`;
    case "1042":
      return `提示词包含过多非法或不可见字符（错误码 ${code}），请修改后重试。`;
    case "2013":
    case "invalid_request_error":
    case "invalid_seconds":
    case "invalid_video_request":
      return `视频服务拒绝了请求参数（错误码 ${code}）。请核对 Base URL 是否指向兼容的视频创建接口，以及模型 ID、时长和尺寸是否受支持。`;
    default:
      return undefined;
  }
}

/** 根据已确认的创建阶段提供可展示的原因。 */
function unconfirmedVideoSubmission(
  error: VideoProviderError | undefined,
  receivedReceipt: boolean,
): string {
  if (receivedReceipt) return "视频服务已返回任务编号，本地保存回执失败。";
  if (error?.code === "INVALID_RESPONSE") {
    switch (error.response?.reason) {
      case "non_json_content_type":
        return "视频服务返回了非 JSON 响应（可能是网页或接口路径不匹配），请核对 Base URL 与视频协议是否匹配。";
      case "provider_error":
        return error.response.providerErrorCode
          ? `视频服务返回业务错误（错误码 ${error.response.providerErrorCode}），无法确认任务状态。`
          : "视频服务返回了业务错误响应，未取得有效任务编号。";
      case "missing_task_id":
        return "视频服务返回的 JSON 缺少 MiniMax H3 V2 的 task_id 字段，请核对中转站是否兼容 MiniMax H3 V2 协议。";
      case "missing_id":
        return "视频服务返回的 JSON 缺少 OpenAI Videos 的 id 字段，请确认该接口兼容 POST /videos 协议。";
      case "invalid_task_id":
      case "invalid_id":
        return "视频服务返回的任务编号格式无效，无法继续查询任务状态。";
      default:
        return "无法从视频服务的创建回执中取得有效任务编号。";
    }
  }
  if (error?.code === "RESPONSE_TOO_LARGE") return "无法从视频服务的创建回执中取得有效任务编号。";
  if (error?.code === "NETWORK_ERROR") {
    if (error.network?.phase === "response-body")
      return "已收到视频服务响应，但读取任务回执时连接中断或超时。";
    return "创建请求连接中断或超时，无法确认视频服务是否已接收。";
  }
  if (error?.httpStatus !== undefined)
    return `视频服务返回 HTTP ${error.httpStatus}，无法确认任务是否已创建。`;
  return "无法确认视频任务是否已创建。";
}
