import {
  canvasExecutionPageSchema,
  canvasExecutionSchema,
  canvasLayoutSchema,
  canvasWorkflowSchema,
  listCanvasModelsResponseSchema,
  canvasImagePageSchema,
  type CanvasImageQuery,
  type CanvasDefinition,
  type CanvasExecutionQuery,
  type CanvasLayout,
  type SubmitCanvasExecutionRequest,
} from "@meerkat/protocol";
import { buildBackendUrl, request } from "./connection.js";

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/video-canvas`;
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** 只读加载可用的画布模型目录。 */
export async function listCanvasModels(signal?: AbortSignal) {
  return listCanvasModelsResponseSchema.parse(
    await (await request("/api/video-canvas/models", signal ? { signal } : undefined)).json(),
  );
}
/** 读取画布，定义不存在时由调用方显式初始化；读取绝不提交模型请求。 */
export async function getCanvas(projectId: string, signal?: AbortSignal) {
  return canvasWorkflowSchema.parse(
    await (await request(base(projectId), signal ? { signal } : undefined)).json(),
  );
}
/** 初始化空画布，不覆盖已有定义、不创建执行或调用模型。 */
export async function initializeCanvas(projectId: string) {
  return canvasWorkflowSchema.parse(
    await (await request(base(projectId), { method: "POST" })).json(),
  );
}
/** 按预期版本保存完整业务定义，失败时客户端须保留本地草稿。 */
export async function saveCanvas(
  projectId: string,
  expectedRevision: number,
  definition: CanvasDefinition,
) {
  return canvasWorkflowSchema.parse(
    await (await request(base(projectId), json("PUT", { expectedRevision, definition }))).json(),
  );
}
/** 布局拥有独立版本，与执行状态及生成草稿无关。 */
export async function getCanvasLayout(projectId: string, signal?: AbortSignal) {
  return canvasLayoutSchema.parse(
    await (await request(`${base(projectId)}/layout`, signal ? { signal } : undefined)).json(),
  );
}
/** 原子保存独立布局；冲突不覆盖客户端布局。 */
export async function saveCanvasLayout(
  projectId: string,
  expectedRevision: number,
  layout: CanvasLayout,
) {
  return canvasLayoutSchema.parse(
    await (
      await request(`${base(projectId)}/layout`, json("PUT", { expectedRevision, layout }))
    ).json(),
  );
}
/** 发送已持久化的原身份；无客户端重试策略，重发必须由用户明确触发。 */
export async function submitCanvasExecution(
  projectId: string,
  identity: SubmitCanvasExecutionRequest,
) {
  return canvasExecutionSchema.parse(
    await (await request(`${base(projectId)}/executions`, json("POST", identity))).json(),
  );
}
/** 仅查询原执行，不存在或网络失败均不能成为自动新建付费身份的依据。 */
export async function getCanvasExecution(projectId: string, executionId: string) {
  return canvasExecutionSchema.parse(
    await (
      await request(`${base(projectId)}/executions/${encodeURIComponent(executionId)}`)
    ).json(),
  );
}
/** 按节点与 action 稳定分页，历史不从当前模型配置反查。 */
export async function listCanvasExecutions(projectId: string, query: CanvasExecutionQuery) {
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) parameters.set(key, String(value));
  return canvasExecutionPageSchema.parse(
    await (await request(`${base(projectId)}/executions?${parameters.toString()}`)).json(),
  );
}
/** 只取消未提交执行或显式结束未知观察；不抹去原状态，也不重新提交。 */
export async function closeCanvasExecution(projectId: string, executionId: string, cancel = false) {
  return canvasExecutionSchema.parse(
    await (
      await request(
        `${base(projectId)}/executions/${encodeURIComponent(executionId)}/${cancel ? "cancel" : "close"}`,
        { method: "POST" },
      )
    ).json(),
  );
}
/** 应用原节点文本候选时重新检查版本、锁与引用；不修改当前图片或自动生成。 */
export async function applyCanvasPrompt(
  projectId: string,
  nodeId: string,
  resultId: string,
  expectedRevision: number,
) {
  return canvasWorkflowSchema.parse(
    await (
      await request(
        `${base(projectId)}/apply-prompt`,
        json("POST", { nodeId, resultId, expectedRevision }),
      )
    ).json(),
  );
}
/** 为图片节点导入当前图，或为视频节点设置 PNG 首帧。 */
export async function importCanvasImage(
  projectId: string,
  nodeId: string,
  expectedRevision: number,
  file: File,
) {
  const query = new URLSearchParams({
    nodeId,
    expectedRevision: String(expectedRevision),
    fileName: file.name,
  });
  return canvasWorkflowSchema.parse(
    await (
      await request(`${base(projectId)}/assets?${query.toString()}`, {
        method: "POST",
        headers: { "content-type": file.type },
        body: file,
      })
    ).json(),
  );
}
/** 读取本项目已有图片元数据，按稳定素材身份分页，不触发任何模型调用。 */
export async function listCanvasImages(
  projectId: string,
  query: CanvasImageQuery,
  signal?: AbortSignal,
) {
  const parameters = new URLSearchParams({
    limit: String(query.limit),
    ...(query.cursor ? { cursor: query.cursor } : {}),
    ...(query.mediaType ? { mediaType: query.mediaType } : {}),
  });
  return canvasImagePageSchema.parse(
    await (
      await request(
        `${base(projectId)}/assets?${parameters.toString()}`,
        signal ? { signal } : undefined,
      )
    ).json(),
  );
}
/** 返回带认证的项目媒体地址，MP4 可用于浏览器 Range 播放。 */
export function canvasAssetUrl(projectId: string, assetId: string, download = false): string {
  return buildBackendUrl(
    `${base(projectId)}/assets/${encodeURIComponent(assetId)}${download ? "?download=1" : ""}`,
    true,
  );
}
export const canvasImageUrl = canvasAssetUrl;
