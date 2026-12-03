import {
  submitCanvasExecutionRequestSchema,
  type SubmitCanvasExecutionRequest,
} from "@meerkat/protocol";

const key = (projectId: string) =>
  `meerkat.video-canvas.pending.v1.${import.meta.env.MODE}.${projectId}`;

/** 按构建运行环境隔离原提交身份；损坏或存储不可用时拒绝生成，不能隐式换 ID。 */
export function readPendingCanvasSubmission(
  projectId: string,
): SubmitCanvasExecutionRequest | null {
  const content = localStorage.getItem(key(projectId));
  if (content === null) return null;
  try {
    return submitCanvasExecutionRequestSchema.parse(JSON.parse(content) as unknown);
  } catch {
    throw new Error("本地提交身份无法读取，已阻止新调用；请保留数据并修复存储。");
  }
}

/** 必须在首次 POST 前成功写入并读回；失败时调用方不得发送生成请求。 */
export function writePendingCanvasSubmission(
  projectId: string,
  input: SubmitCanvasExecutionRequest,
): void {
  const value = submitCanvasExecutionRequestSchema.parse(input);
  const original = readPendingCanvasSubmission(projectId);
  if (original && JSON.stringify(original) !== JSON.stringify(value))
    throw new Error("本项目已有待确认提交身份，请先查询原执行，不能覆盖为新调用。");
  localStorage.setItem(key(projectId), JSON.stringify(value));
  if (JSON.stringify(readPendingCanvasSubmission(projectId)) !== JSON.stringify(value))
    throw new Error("无法持久保存提交身份，本次生成尚未发送。");
}

/** 仅在确认原执行已展示或明确未接收后删除；查询未找到和查询失败不能调用此方法。 */
export function clearPendingCanvasSubmission(
  projectId: string,
  executionId: string,
): SubmitCanvasExecutionRequest | null {
  if (readPendingCanvasSubmission(projectId)?.executionId === executionId)
    localStorage.removeItem(key(projectId));
  return readPendingCanvasSubmission(projectId);
}
