import { createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import {
  VideoProviderError,
  type VideoProviderClient,
  type VideoPreparedRequest,
  type VideoResultSource,
  type VideoTaskHandle,
  type VideoTaskObservation,
} from "@meerkat/model-providers";
import {
  MAX_GENERATED_VIDEO_BYTES,
  isVideoModelEndpoint,
  resolveCanvasVideoParameters,
  type CanvasExecutionModelSnapshot,
  type CanvasExecutionResultCode,
  type CanvasModelSnapshot,
  type CanvasVideoGeneration,
  type CanvasVideoProgress,
  type CanvasVideoSpecification,
  type VideoPixelSize,
} from "@meerkat/protocol";
import type { PhotonImage } from "@silvia-odwyer/photon-node";

import type { ModelProviderService } from "../model/configure.js";
import {
  describeConfiguredVideoModel,
  videoAdapterForEndpoint,
} from "../model/video-configuration.js";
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

/** 单次提交句柄仅暴露模型和本次请求的诊断字段，正文与凭证留在服务内部。 */
export interface PreparedCanvasVideoCall {
  readonly model: CanvasModelSnapshot;
  readonly requestKind: VideoPreparedRequest["kind"];
  readonly durationSeconds: number;
  readonly size: VideoPixelSize | undefined;
  readonly hasFirstFrame: boolean;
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
    { request: VideoPreparedRequest; connection: VideoConnection }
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
    if (
      !specification ||
      !isVideoModelEndpoint(configured.endpointType) ||
      !provider.credential.apiKey
    )
      throw new ApiServiceError("MODEL_NOT_FOUND", "所选配置不是可用的视频模型。");
    const output = resolveCanvasVideoParameters(parameters, specification, firstFrameId !== null);
    if (output.issue) throw new ApiServiceError("INVALID_REQUEST", output.issue);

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
      firstFrame = output.size
        ? await fitVideoFirstFrame(data, dimensions, output.size, limits)
        : data;
    }
    const adapter = videoAdapterForEndpoint(configured.endpointType);
    const profileId = specification.modelId === model.modelId ? undefined : specification.modelId;
    try {
      const request = adapter.prepareRequest({
        modelId: model.modelId,
        profileId,
        prompt,
        format: specification.format,
        durationSeconds: output.durationSeconds,
        ...(output.size ? { size: output.size } : {}),
        ...(output.resolution ? { resolution: output.resolution } : {}),
        ...(output.aspectRatio ? { aspectRatio: output.aspectRatio } : {}),
        ...(firstFrame
          ? { operation: "first-frame-to-video", firstFrame }
          : { operation: "text-to-video" }),
      });
      const client = adapter.createClient({
        baseURL: provider.credential.baseURL,
        apiKey: provider.credential.apiKey,
        profileId,
      });
      const prepared = Object.freeze({
        model,
        requestKind: request.kind,
        durationSeconds: output.durationSeconds,
        size: output.size,
        hasFirstFrame: firstFrame !== undefined,
      });
      this.prepared.set(prepared, {
        request,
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
    const handle = await call.connection.client.submit(call.request, signal);
    return {
      connection: call.connection,
      receipt: { ...handle, connectionFingerprint: call.connection.connectionFingerprint },
    };
  }

  /** 恢复原视频任务，仅在历史端点、当前模型和连接指纹全部匹配时返回续查句柄。 */
  public restore(
    model: CanvasExecutionModelSnapshot,
    receipt: CanvasStoredVideoTask,
  ): CanvasVideoTask | null {
    const provider = this.providers.getProvider(model.providerId);
    const configured = provider?.models.find((item) => item.id === model.modelConfigId);
    if (
      provider?.type !== "video" ||
      !provider.credential.apiKey ||
      !configured ||
      !isVideoModelEndpoint(configured.endpointType) ||
      configured.endpointType !== model.endpointType ||
      configured.modelId !== model.modelId
    )
      return null;
    const specification = describeConfiguredVideoModel(configured);
    if (!specification) return null;
    const profileId = specification.modelId === model.modelId ? undefined : specification.modelId;
    try {
      const adapter = videoAdapterForEndpoint(configured.endpointType);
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
        return this.download(
          client,
          { handle, url: observation.downloadUrl },
          deadlineAt,
          signal,
          shutdown,
        );
      }
      await onProgress({ status: observation.status, percent: observation.progress });
      await waitWithinDeadline(client.pollIntervalMs, deadlineAt, signal);
    }
    return observationEnded(shutdown);
  }

  private async download(
    client: VideoProviderClient,
    source: VideoResultSource,
    deadlineAt: number,
    signal: AbortSignal,
    shutdown: AbortSignal,
  ): Promise<VideoObservationResult> {
    for (let attempt = 0; !signal.aborted; attempt++) {
      try {
        const data = await client.download(source, MAX_GENERATED_VIDEO_BYTES, signal);
        return isValidMp4(data)
          ? { status: "completed", data }
          : { status: "failed", code: "INVALID_OUTPUT", message: "视频服务返回的 MP4 无效。" };
      } catch (error) {
        const delay = retryDelay(error, DOWNLOAD_RETRY_DELAYS[attempt]);
        if (delay === undefined || signal.aborted) break;
        await waitWithinDeadline(delay, deadlineAt, signal);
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

/**
 * 将已校验的 PNG 居中适配到模型配置的目标尺寸，生成本次请求专用的字节。
 * @param source 原 PNG 字节。
 * @param dimensions 已从原图读取的宽高。
 * @param size 模型配置允许的目标尺寸。
 * @param limits 首帧的宽高与宽高比限制，自定义尺寸须落在该范围内。
 * @returns 尺寸相同时的原字节，或居中裁切、等比缩放后的 PNG。
 * @throws {ApiServiceError} 目标尺寸超出首帧限制，或无法解码、生成目标 PNG 时拒绝提交。
 */
async function fitVideoFirstFrame(
  source: Buffer,
  { width, height }: { width: number; height: number },
  size: VideoPixelSize,
  limits: NonNullable<CanvasVideoSpecification["firstFrame"]>,
): Promise<Buffer> {
  if (size === `${width}x${height}`) return source;

  const [widthText, heightText] = size.split("x");
  const targetWidth = Number(widthText);
  const targetHeight = Number(heightText);
  // 自定义尺寸可能远超首帧限制，先拒绝再缩放，避免生成超大 PNG。
  if (
    [targetWidth, targetHeight].some(
      (value) => value < limits.minDimension || value > limits.maxDimension,
    )
  )
    throw new ApiServiceError(
      "INVALID_REQUEST",
      `所选输出尺寸的宽高均须在 ${limits.minDimension}–${limits.maxDimension} 像素之间。`,
    );
  const targetRatio = targetWidth / targetHeight;
  if (
    limits.aspectRatio &&
    (targetRatio < limits.aspectRatio.min || targetRatio > limits.aspectRatio.max)
  )
    throw new ApiServiceError(
      "INVALID_REQUEST",
      `所选输出尺寸的宽高比须在 ${limits.aspectRatio.min}–${limits.aspectRatio.max} 之间。`,
    );
  const cropWidth = Math.min(width, Math.round((height * targetWidth) / targetHeight));
  const cropHeight = Math.min(height, Math.round((width * targetHeight) / targetWidth));
  const left = Math.floor((width - cropWidth) / 2);
  const top = Math.floor((height - cropHeight) / 2);

  let original: PhotonImage | undefined;
  let cropped: PhotonImage | undefined;
  let scaled: PhotonImage | undefined;
  try {
    const photon = await import("@silvia-odwyer/photon-node");
    original = photon.PhotonImage.new_from_byteslice(source);
    if (cropWidth !== width || cropHeight !== height)
      cropped = photon.crop(original, left, top, left + cropWidth, top + cropHeight);
    scaled = photon.resize(
      cropped ?? original,
      targetWidth,
      targetHeight,
      photon.SamplingFilter.CatmullRom,
    );
    return Buffer.from(scaled.get_bytes());
  } catch {
    throw new ApiServiceError(
      "INVALID_REQUEST",
      "首帧无法自动适配输出尺寸，请选择另一张 PNG 图片。",
    );
  } finally {
    scaled?.free();
    cropped?.free();
    original?.free();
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
