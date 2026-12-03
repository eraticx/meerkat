import { randomUUID } from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  IMAGE_GENERATION_TIMEOUT_MS,
  IMAGES_API,
  createImageProviderApi,
  getImageProviderAdapter,
  prepareImageProviderRequest,
  type ImageProviderFailure,
  type ResolvedImageRequest,
} from "@meerkat/model-providers";
import {
  canvasImageParametersSchema,
  resolveCanvasImageOperation,
  resolveCanvasImageSize,
  type CanvasCallConclusion,
  type CanvasImageParameters,
  type CanvasModelSelection,
  type CanvasModelSnapshot,
} from "@meerkat/protocol";

import { ImageOutputValidationError, validateImageBytes } from "../image-generation/image-bytes.js";
import type { ModelProviderService } from "../model/configure.js";
import { ApiServiceError } from "../server/errors.js";
import {
  CANVAS_IMAGE_INPUT_BYTES,
  CANVAS_IMAGE_OUTPUT_BYTES,
  captureCanvasModel,
  describeCanvasImageModel,
  listCanvasModels,
} from "./models.js";

/** 准备句柄公开本次模型身份，其余请求参数及凭证由服务保存在内存中。 */
export interface PreparedCanvasImageCall {
  readonly model: CanvasModelSnapshot;
}

/** 本次调用读取的规范化产物；结果 ID 与文件发布由画布执行层另行分配。 */
export interface CanvasImageCallResult {
  readonly conclusion: CanvasCallConclusion;
  readonly images: readonly (ImageContent & { width: number; height: number })[];
  /** 只保留枚举和 HTTP 状态，不复制原始响应、错误消息或请求地址。 */
  readonly diagnostics?: Pick<ImageProviderFailure, "stage" | "code" | "httpStatus">;
}

interface ImageCallContext {
  readonly prompt: string;
  readonly images: ImageContent[];
  readonly request: ResolvedImageRequest;
  readonly baseURL: string;
  readonly apiKey: string | undefined;
}

/** 画布专用的单次图片调用边界，不依赖聊天附件、Session 或工作流数据库。 */
export class CanvasImageModelService {
  private readonly prepared = new WeakMap<PreparedCanvasImageCall, ImageCallContext>();

  public constructor(
    private readonly runtime: ModelRuntime,
    private readonly providers: ModelProviderService,
  ) {}

  /** 返回按配置身份区分的已启用图片模型；不注册模型或发起请求。 */
  public listModels() {
    return listCanvasModels(this.providers).imageModels;
  }

  /**
   * 从同一份模型快照解析操作和输出规格，再加载并校验图片输入。
   * @param input 模型选择、最终提示词、显式输入图数量、按引用顺序读取图片的回调和输出参数。
   * @returns 仅可执行一次的准备句柄。凭证及输入保存在内存中。
   * @throws {ApiServiceError} 模型、操作、参数或输入不兼容时拒绝。
   */
  public async prepareCall(input: {
    model: CanvasModelSelection;
    prompt: string;
    inputImageCount: number;
    loadImages: () => Promise<readonly ImageContent[]>;
    parameters: CanvasImageParameters;
  }): Promise<PreparedCanvasImageCall> {
    const { provider, configured, model } = captureCanvasModel(this.providers, input.model);
    const selected = describeCanvasImageModel(provider, configured);
    if (!selected) throw new ApiServiceError("MODEL_NOT_FOUND", "所选配置不是可用的图片模型。");
    const { operation, issue } = resolveCanvasImageOperation(
      input.inputImageCount,
      selected.catalog,
    );
    if (operation === null) throw new ApiServiceError("INVALID_REQUEST", issue);
    const parameters = canvasImageParametersSchema.safeParse(input.parameters);
    if (!parameters.success) throw new ApiServiceError("INVALID_REQUEST", "图片输出参数无效。");
    const { aspectRatio, resolution, quality } = parameters.data;
    const outputSize = resolveCanvasImageSize(parameters.data, selected.catalog.parameters);
    if (outputSize.issue) throw new ApiServiceError("INVALID_REQUEST", outputSize.issue);
    if (typeof input.prompt !== "string" || !input.prompt.trim() || input.prompt.length > 32_000)
      throw new ApiServiceError("INVALID_REQUEST", "图片提示词不能为空，且不能超过 32000 个字符。");
    let request: ResolvedImageRequest;
    try {
      request = getImageProviderAdapter(selected.description.provider).resolveRequest({
        model: selected.description,
        operation,
        quality: quality ?? selected.catalog.parameters.defaults.quality,
        ...(outputSize.size ? { pixelSize: outputSize.size } : { aspectRatio, resolution }),
      });
    } catch (error) {
      throw new ApiServiceError(
        "INVALID_REQUEST",
        error instanceof Error ? error.message : "图片输出规格无效。",
      );
    }
    const images = (await input.loadImages()).map((image) => Object.freeze({ ...image }));
    try {
      for (const image of images) validateImageBytes(image, CANVAS_IMAGE_INPUT_BYTES);
      // 用实际发送的请求描述预检完整输入，以便在接收执行前拒绝不兼容的来源。
      prepareImageProviderRequest({
        resolved: request,
        payload: { model: request.modelId, prompt: input.prompt, n: 1, ...request.outputOptions },
        images,
        maxInputBytes: CANVAS_IMAGE_INPUT_BYTES,
      });
    } catch (error) {
      throw new ApiServiceError(
        "INVALID_REQUEST",
        error instanceof ImageOutputValidationError
          ? "输入图片的格式、编码、完整性或尺寸无效。"
          : error instanceof Error
            ? error.message
            : "图片输入或输出规格无效。",
      );
    }
    const prepared = Object.freeze({ model });
    this.prepared.set(prepared, {
      prompt: input.prompt,
      images,
      request,
      baseURL: provider.credential.baseURL,
      apiKey: provider.credential.apiKey,
    });
    return prepared;
  }

  /**
   * 执行已准备的输入；独立注册并释放模型，最多一次生成请求，禁止复用句柄或自动重试。
   * @param prepared - 本服务生成的未消费句柄，调用不再读取全局模型配置。
   * @param context - 当前执行的取消信号；请求发出后的取消不能证明上游未执行。
   * @returns 调用结论、全部已读取且有效的候选及有界诊断；不写入素材或历史。
   * @throws {ApiServiceError} 句柄已使用、属于其他服务或本地注册失败时拒绝。
   */
  public async executeCall(
    prepared: PreparedCanvasImageCall,
    context: { signal?: AbortSignal } = {},
  ): Promise<CanvasImageCallResult> {
    const input = this.prepared.get(prepared);
    if (!input)
      throw new ApiServiceError("INVALID_REQUEST", "图片调用准备句柄无效或已使用，请新建执行。");
    this.prepared.delete(prepared);
    if (context.signal?.aborted)
      return {
        images: [],
        conclusion: {
          status: "cancelled",
          resultCode: "CANCELLED",
          message: "图片请求尚未发送，已取消。",
        },
      };
    const providerId = `${prepared.model.providerId}:canvas-images:${randomUUID()}`;
    let failure: ImageProviderFailure | undefined;
    let status: number | undefined;
    let requestStarted = false;
    try {
      this.runtime.registerProvider(providerId, {
        name: prepared.model.providerName,
        baseUrl: input.baseURL,
        apiKey: input.apiKey ?? "meerkat-runtime",
        images: {
          [IMAGES_API]: createImageProviderApi({
            request: input.request,
            maxImageBytes: CANVAS_IMAGE_OUTPUT_BYTES,
            maxInputBytes: CANVAS_IMAGE_INPUT_BYTES,
            anonymous: !input.apiKey,
            onFailure: (value) => {
              failure = value;
            },
          }),
        },
        models: [
          {
            type: "image",
            id: prepared.model.modelId,
            name: prepared.model.modelName,
            api: IMAGES_API,
            input: input.request.operation === "text-to-image" ? ["text"] : ["text", "image"],
            output: ["image"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      });
      const model = this.runtime.getModelOfType("image", providerId, prepared.model.modelId);
      if (!model) throw new ApiServiceError("MODEL_NOT_FOUND", "无法注册本次图片模型。");
      requestStarted = true;
      const response = await this.runtime.generateImages(
        model,
        {
          input: [{ type: "text", text: input.prompt }, ...input.images],
        },
        {
          apiKey: input.apiKey ?? "meerkat-runtime",
          maxRetries: 0,
          timeoutMs: IMAGE_GENERATION_TIMEOUT_MS,
          ...(context.signal ? { signal: context.signal } : {}),
          onResponse: (value) => {
            status = value.status;
          },
        },
      );
      const images: (ImageContent & { width: number; height: number })[] = [];
      let invalid = false;
      let totalBytes = 0;
      for (const image of response.output) {
        if (image.type !== "image") {
          invalid = true;
          continue;
        }
        try {
          const dimensions = validateImageBytes(image, CANVAS_IMAGE_OUTPUT_BYTES - totalBytes);
          totalBytes += Buffer.byteLength(image.data, "base64");
          images.push({ ...image, ...dimensions });
        } catch {
          invalid = true;
        }
      }
      return {
        images,
        conclusion: imageConclusion(response.stopReason, images.length, invalid, failure, status),
        ...(failure
          ? {
              diagnostics: {
                stage: failure.stage,
                code: failure.code,
                ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
              },
            }
          : {}),
      };
    } catch (error) {
      if (error instanceof ApiServiceError) throw error;
      if (!requestStarted)
        throw new ApiServiceError(
          "MODEL_REQUEST_FAILED",
          "图片模型本地注册失败，本次请求尚未发送。",
        );
      // 无法证明请求尚未发出时保持未知，不以异常或取消提示用户可直接重新付费。
      return {
        images: [],
        conclusion: {
          status: "unknown",
          resultCode: "OUTCOME_UNKNOWN",
          message: "无法确认图片调用结果，请查询原执行，不要重复提交。",
        },
      };
    } finally {
      this.runtime.unregisterProvider(providerId);
    }
  }
}

/** 候选有效不覆盖调用失败；响应或下载故障仍按原结论返回。 */
function imageConclusion(
  stopReason: string,
  count: number,
  invalid: boolean,
  failure: ImageProviderFailure | undefined,
  status: number | undefined,
): CanvasCallConclusion {
  if (failure?.stage === "download")
    return {
      status: "failed",
      resultCode: "DOWNLOAD_FAILED",
      message: "部分图片下载失败，已读取的有效候选予以保留。",
    };
  if (
    invalid ||
    (failure?.stage === "response" &&
      !["TIMEOUT", "NETWORK_ERROR", "ABORTED"].includes(failure.code))
  )
    return {
      status: "failed",
      resultCode: "INVALID_OUTPUT",
      message: "图片服务返回了无效或不完整的产物，已读取的有效候选予以保留。",
    };
  if (status !== undefined && [400, 401, 402, 403, 404, 405, 413, 415, 422, 429].includes(status))
    return {
      status: "failed",
      resultCode: "UPSTREAM_REJECTED",
      message: "图片服务明确拒绝了本次请求，请检查模型配置和输入。",
    };
  if (stopReason === "stop" && !failure)
    return count > 0
      ? { status: "completed", resultCode: null, message: null }
      : { status: "failed", resultCode: "NO_OUTPUT", message: "图片服务未返回图片。" };
  return {
    status: "unknown",
    resultCode: "OUTCOME_UNKNOWN",
    message: "无法确认图片调用结果，请查询原执行，不要重复提交。",
  };
}
