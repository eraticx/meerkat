import { createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import {
  getVideoProviderAdapter,
  VideoProviderError,
  type VideoProviderClient,
  type VideoTaskHandle,
  type VideoTaskObservation,
} from "@meerkat/model-providers";
import {
  MAX_GENERATED_VIDEO_BYTES,
  type CanvasExecutionResultCode,
  type CanvasModelSnapshot,
  type CanvasVideoGeneration,
  type CanvasVideoProgress,
} from "@meerkat/protocol";

import type { ModelProviderService } from "../model/configure.js";
import { describeConfiguredVideoModel } from "../model/video-configuration.js";
import { isValidMp4 } from "../project/video-asset-store.js";
import { ApiServiceError } from "../server/errors.js";
import { readCanvasImage } from "./content.js";
import type { CanvasStoredVideoTask } from "./execution-metadata.js";
import { captureCanvasModel, describeCanvasVideoModel } from "./models.js";
import type { CanvasWorkspace } from "./workspace.js";

/** 本地观察期限以首次提交时间为起点，重启沿用原期限。 */
export const CANVAS_VIDEO_OBSERVATION_MS = 30 * 60_000;
const QUERY_RETRY_DELAYS = [5_000, 10_000, 20_000, 40_000, 60_000];
const DOWNLOAD_RETRY_DELAYS = [2_000, 4_000];

/** 返回给画布执行层的单次准备句柄。请求体和凭证只在本进程内持有。 */
export interface PreparedCanvasVideoCall {
  readonly model: CanvasModelSnapshot;
}

interface VideoConnection {
  readonly client: VideoProviderClient;
  readonly modelId: string;
  readonly connectionFingerprint: string;
}

/** 绑定原连接的已创建视频任务，可从私有回执恢复。 */
export interface CanvasVideoTask {
  readonly connection: VideoConnection;
  readonly receipt: CanvasStoredVideoTask;
}

type VideoObservationResult =
  | { status: "completed"; data: Buffer }
  | { status: "failed" | "unknown"; code: CanvasExecutionResultCode; message: string }
  | { status: "interrupted" };

/** 准备并调用视频供应商。执行记录、重启调度与项目文件由画布执行层管理。 */
export class CanvasVideoModelService {
  private readonly prepared = new WeakMap<
    PreparedCanvasVideoCall,
    { body: string; connection: VideoConnection }
  >();

  public constructor(private readonly providers: ModelProviderService) {}

  /** 按已保存草稿和本次首帧校验并冻结请求。参数或素材不兼容时在接收执行前拒绝。 */
  public async prepareCall(
    workspace: CanvasWorkspace,
    root: string,
    generation: CanvasVideoGeneration,
    firstFrameId: string | null,
  ): Promise<PreparedCanvasVideoCall> {
    const { model: selection, parameters } = generation.actions["generate-video"];
    if (!selection.providerId || !selection.modelConfigId)
      throw new ApiServiceError("MODEL_NOT_FOUND", "请选择已启用的视频模型。");
    const { provider, configured, model } = captureCanvasModel(this.providers, {
      providerId: selection.providerId,
      modelConfigId: selection.modelConfigId,
    });
    const specification = describeCanvasVideoModel(provider, configured);
    if (!specification || !provider.videoProvider || !provider.credential.apiKey)
      throw new ApiServiceError("MODEL_NOT_FOUND", "所选配置不是可用的视频模型。");

    const prompt = generation.prompt.trim();
    const maxPromptCharacters = specification.maxPromptCharacters;
    if (maxPromptCharacters !== undefined && [...prompt].length > maxPromptCharacters)
      throw new ApiServiceError("INVALID_REQUEST", `提示词最多 ${maxPromptCharacters} 个字符。`);

    let firstFrame: Buffer | undefined;
    if (firstFrameId) {
      const limits = specification.firstFrame;
      if (!limits || !specification.operations.includes("first-frame-to-video"))
        throw new ApiServiceError("INVALID_REQUEST", "所选视频模型不支持首帧图片。");
      const metadata = await workspace.assets.describe(root, firstFrameId);
      if (metadata.mediaType !== limits.mediaType || metadata.size > limits.maxBytes)
        throw new ApiServiceError("INVALID_REQUEST", "首帧须为符合模型大小限制的 PNG 图片。");
      const { data, dimensions } = await readCanvasImage(workspace.assets, root, firstFrameId);
      if (
        [dimensions.width, dimensions.height].some(
          (size) => size < limits.minDimension || size > limits.maxDimension,
        )
      )
        throw new ApiServiceError(
          "INVALID_REQUEST",
          `首帧图片宽高均须在 ${limits.minDimension}–${limits.maxDimension} 像素之间。`,
        );
      const ratio = dimensions.width / dimensions.height;
      const bounds = limits.aspectRatio;
      if (bounds && (ratio < bounds.min || ratio > bounds.max))
        throw new ApiServiceError(
          "INVALID_REQUEST",
          `首帧宽高比须在 ${bounds.min}–${bounds.max} 之间。`,
        );
      firstFrame = data;
    }
    const adapter = getVideoProviderAdapter(provider.videoProvider);
    const profileId = specification.modelId === model.modelId ? undefined : specification.modelId;
    try {
      const body = adapter.prepareRequest({
        modelId: model.modelId,
        profileId,
        prompt,
        ...(parameters.durationSeconds !== undefined
          ? { durationSeconds: parameters.durationSeconds }
          : {}),
        ...(parameters.resolution !== undefined ? { resolution: parameters.resolution } : {}),
        ...(firstFrame
          ? { operation: "first-frame-to-video", firstFrame }
          : {
              operation: "text-to-video",
              ...(parameters.aspectRatio ? { aspectRatio: parameters.aspectRatio } : {}),
            }),
      });
      const client = adapter.createClient({
        baseURL: provider.credential.baseURL,
        apiKey: provider.credential.apiKey,
        profileId,
      });
      const prepared = Object.freeze({ model });
      this.prepared.set(prepared, {
        body,
        connection: videoConnection(client, model.modelId, provider.credential.apiKey, profileId),
      });
      return prepared;
    } catch (error) {
      if (error instanceof VideoProviderError)
        throw new ApiServiceError("INVALID_REQUEST", "请检查视频提示词、输出参数和模型连接。");
      throw error;
    }
  }

  /** 消费一次准备句柄并提交。返回的原任务回执须持久化后才能查询。 */
  public async submit(
    prepared: PreparedCanvasVideoCall,
    signal: AbortSignal,
  ): Promise<CanvasVideoTask> {
    const call = this.prepared.get(prepared);
    if (!call) throw new VideoProviderError("INVALID_REQUEST");
    this.prepared.delete(prepared);
    const handle = await call.connection.client.submit(call.body, signal);
    return {
      connection: call.connection,
      receipt: { ...handle, connectionFingerprint: call.connection.connectionFingerprint },
    };
  }

  /** 用稳定配置 ID 和连接指纹校验续查连接。任一身份不符时保留原执行的未知结论。 */
  public restore(
    model: CanvasModelSnapshot,
    receipt: CanvasStoredVideoTask,
  ): CanvasVideoTask | null {
    const provider = this.providers.getProvider(model.providerId);
    const configured = provider?.models.find((item) => item.id === model.modelConfigId);
    if (
      !provider?.videoProvider ||
      !provider.credential.apiKey ||
      !configured ||
      configured.endpointType !== model.endpointType ||
      configured.modelId !== model.modelId
    )
      return null;
    const specification = describeConfiguredVideoModel(provider.videoProvider, configured);
    if (!specification) return null;
    const profileId = specification.modelId === model.modelId ? undefined : specification.modelId;
    try {
      const adapter = getVideoProviderAdapter(provider.videoProvider);
      const client = adapter.createClient({
        baseURL: provider.credential.baseURL,
        apiKey: provider.credential.apiKey,
        profileId,
      });
      const connection = videoConnection(
        client,
        model.modelId,
        provider.credential.apiKey,
        profileId,
      );
      return connection.connectionFingerprint === receipt.connectionFingerprint
        ? { connection, receipt }
        : null;
    } catch (error) {
      if (error instanceof VideoProviderError) return null;
      throw error;
    }
  }

  /** 只观察原任务，在时限内读取其 MP4。回调仅接收安全的状态与进度。 */
  public async observe(
    task: CanvasVideoTask,
    deadlineAt: number,
    shutdown: AbortSignal,
    onProgress: (progress: CanvasVideoProgress) => Promise<void>,
  ): Promise<VideoObservationResult> {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) return observationEnded(shutdown);
    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(remaining)]);
    const { client, modelId } = task.connection;
    const handle: VideoTaskHandle = task.receipt;
    let consecutiveErrors = 0;
    while (!signal.aborted) {
      let observation: VideoTaskObservation;
      try {
        observation = await client.retrieve(modelId, handle, signal);
      } catch (error) {
        if (signal.aborted) return observationEnded(shutdown);
        const delay = retryDelay(error, QUERY_RETRY_DELAYS[consecutiveErrors++]);
        if (delay === undefined) break;
        await waitWithinDeadline(Math.max(delay, client.pollIntervalMs), deadlineAt, signal);
        continue;
      }
      consecutiveErrors = 0;
      if (observation.status === "failed")
        return { status: "failed", code: "CALL_FAILED", message: "视频服务报告生成失败。" };
      if (observation.status === "succeeded") {
        await onProgress({ status: "downloading", percent: 100 });
        return this.download(client, observation.downloadUrl, deadlineAt, signal, shutdown);
      }
      await onProgress({ status: observation.status, percent: observation.progress });
      await waitWithinDeadline(client.pollIntervalMs, deadlineAt, signal);
    }
    return observationEnded(shutdown);
  }

  private async download(
    client: VideoProviderClient,
    url: string | null,
    deadlineAt: number,
    signal: AbortSignal,
    shutdown: AbortSignal,
  ): Promise<VideoObservationResult> {
    if (url) {
      for (let attempt = 0; !signal.aborted; attempt++) {
        try {
          const data = await client.download(url, MAX_GENERATED_VIDEO_BYTES, signal);
          return isValidMp4(data)
            ? { status: "completed", data }
            : { status: "failed", code: "INVALID_OUTPUT", message: "视频服务返回的 MP4 无效。" };
        } catch (error) {
          const delay = retryDelay(error, DOWNLOAD_RETRY_DELAYS[attempt]);
          if (delay === undefined || signal.aborted) break;
          await waitWithinDeadline(delay, deadlineAt, signal);
        }
      }
    }
    if (shutdown.aborted) return { status: "interrupted" };
    return {
      status: "failed",
      code: "RESULT_DOWNLOAD_FAILED",
      message: "视频已生成，下载结果失败。",
    };
  }
}

/** 用凭证签名端点与模型身份，供重启后校验原连接。中转模型同时绑定采用的规格。 */
function videoConnection(
  client: VideoProviderClient,
  modelId: string,
  apiKey: string,
  profileId: string | undefined,
): VideoConnection {
  const identity = ["meerkat.canvas.video.v1", client.endpoint, modelId];
  if (profileId) identity.push(profileId);
  return {
    client,
    modelId,
    connectionFingerprint: createHmac("sha256", apiKey)
      .update(JSON.stringify(identity))
      .digest("hex"),
  };
}

function retryDelay(error: unknown, fallback: number | undefined): number | undefined {
  if (fallback === undefined || !(error instanceof VideoProviderError)) return undefined;
  if (error.code === "NETWORK_ERROR") return fallback;
  if (
    error.code === "HTTP_ERROR" &&
    (error.httpStatus === 408 || error.httpStatus === 429 || (error.httpStatus ?? 0) >= 500)
  )
    return Math.max(fallback, error.retryAfterMs ?? 0);
  return undefined;
}

/** 等待下一次读取，最长等待到原观察期限。关闭时立即释放定时器。 */
async function waitWithinDeadline(
  delay: number,
  deadlineAt: number,
  signal: AbortSignal,
): Promise<void> {
  const remaining = deadlineAt - Date.now();
  if (signal.aborted || remaining <= 0) return;
  try {
    await sleep(Math.min(delay, remaining), undefined, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

function observationEnded(shutdown: AbortSignal): VideoObservationResult {
  return shutdown.aborted
    ? { status: "interrupted" }
    : {
        status: "unknown",
        code: "OUTCOME_UNKNOWN",
        message: "未能确认视频任务结果。请查看原执行或结束观察。",
      };
}
