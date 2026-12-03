import { Buffer } from "node:buffer";
import type { AssistantImages, ImageContent, ProviderImages } from "@earendil-works/pi-ai";
import { createModelFetch } from "./fetch.js";
import { getErrorReason } from "./error-reason.js";
import {
  ImageProviderError,
  isImageRecord as isRecord,
  type ImageProviderFailure,
  type PreparedImageProviderRequest,
  type ResolvedImageRequest,
} from "./image-provider-types.js";
import { imageMediaType, validateImageInputs } from "./image-input.js";
import { getImageProviderAdapter } from "./image-request.js";

export const IMAGES_API = "meerkat-images";

/** 单张生成与下载共享的默认时限，保留最长同步生成所需的传输余量。 */
export const IMAGE_GENERATION_TIMEOUT_MS = 600_000;

/**
 * 使用冻结的图片请求创建 Pi 适配器，每次调用最多提交一次生成 POST。
 * @param options - 冻结的图片请求、图片大小限制、匿名访问及脱敏失败观察器。
 * @returns 共享取消信号和超时的适配器；图片下载不携带服务商凭证，失败保留已读取结果。
 */
export function createImageProviderApi(options: {
  request: ResolvedImageRequest;
  maxImageBytes: number;
  maxInputBytes?: number;
  anonymous: boolean;
  onFailure?: (failure: ImageProviderFailure) => void;
}): ProviderImages {
  return {
    generateImages: async (model, context, requestOptions) => {
      const result: AssistantImages = {
        api: model.api,
        provider: model.provider,
        model: model.id,
        output: [],
        stopReason: "stop",
        timestamp: Date.now(),
      };
      const timeoutMs = requestOptions?.timeoutMs ?? IMAGE_GENERATION_TIMEOUT_MS;
      const transport = createModelFetch({ stripAuthorization: options.anonymous, timeoutMs });
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = requestOptions?.signal
        ? AbortSignal.any([timeout, requestOptions.signal])
        : timeout;
      let stage: ImageProviderFailure["stage"] = "request";
      let fallbackCode: ImageProviderFailure["code"] = "REQUEST_FAILED";
      let httpStatus: number | undefined;
      try {
        const images = context.input.filter(
          (block): block is ImageContent => block.type === "image",
        );
        const prompt = context.input
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join("\n");
        if (!prompt.trim()) throw new ImageProviderError("INVALID_REQUEST");
        const payload = {
          model: options.request.modelId,
          prompt,
          n: 1,
          ...options.request.outputOptions,
        };
        const override = await requestOptions?.onPayload?.(payload, model);
        const prepared = override ?? payload;
        if (!isRecord(prepared)) throw new ImageProviderError("INVALID_REQUEST");
        const request = prepareImageProviderRequest({
          resolved: options.request,
          payload: prepared,
          images,
          maxInputBytes: options.maxInputBytes ?? options.maxImageBytes,
        });
        const headers = new Headers({
          accept: "application/json",
          "content-type": "application/json",
        });
        if (requestOptions?.apiKey && !options.anonymous)
          headers.set("authorization", `Bearer ${requestOptions.apiKey}`);
        for (const [key, value] of Object.entries({
          ...model.headers,
          ...requestOptions?.headers,
        })) {
          if (value === null) headers.delete(key);
          else headers.set(key, value);
        }
        if (options.anonymous) headers.delete("authorization");
        // Fetch 负责 multipart 边界，包括自定义请求头预设了 Content-Type 的情况。
        if (request.encoding === "multipart") headers.delete("content-type");
        const fetchRequest = requestOptions?.fetch ?? transport;
        const endpoint = imagesEndpoint(model.baseUrl, request.endpointPath);
        fallbackCode = "NETWORK_ERROR";
        const response = await fetchRequest(endpoint, {
          method: "POST",
          headers,
          body: request.body,
          signal,
          redirect: "error",
        });
        httpStatus = response.status;
        await requestOptions?.onResponse?.(
          { status: response.status, headers: Object.fromEntries(response.headers) },
          model,
        );
        if (!response.ok) throw await readHttpFailure(response, true);
        stage = "response";
        const bytes = await readLimitedBytes(
          response,
          Math.ceil((options.maxImageBytes * 4) / 3) * 4 + 1024 * 1024,
        );
        fallbackCode = "INVALID_RESPONSE";
        const responseBody: unknown = JSON.parse(bytes.toString("utf8"));
        if (
          !isRecord(responseBody) ||
          !Array.isArray(responseBody["data"]) ||
          responseBody["data"].length > 4
        )
          throw new ImageProviderError("INVALID_RESPONSE");
        if (typeof responseBody["id"] === "string") result.responseId = responseBody["id"];
        for (const item of responseBody["data"]) {
          stage = "response";
          httpStatus = response.status;
          fallbackCode = "INVALID_IMAGE";
          if (!isRecord(item)) throw new ImageProviderError("INVALID_IMAGE");
          let imageBytes: Buffer;
          if (typeof item["b64_json"] === "string" && item["b64_json"]) {
            const encoded = item["b64_json"];
            if (
              encoded.length > Math.ceil(options.maxImageBytes / 3) * 4 ||
              !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
            )
              throw new ImageProviderError("INVALID_IMAGE");
            imageBytes = Buffer.from(encoded, "base64");
          } else if (typeof item["url"] === "string") {
            const url = new URL(item["url"]);
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
              throw new ImageProviderError("INVALID_IMAGE");
            stage = "download";
            httpStatus = undefined;
            fallbackCode = "NETWORK_ERROR";
            // A signed CDN URL must not receive provider headers or credentials.
            const image = await fetchRequest(url, { signal });
            httpStatus = image.status;
            if (!image.ok) throw await readHttpFailure(image);
            imageBytes = await readLimitedBytes(image, options.maxImageBytes);
          } else throw new ImageProviderError("INVALID_IMAGE");
          if (!imageBytes.length || imageBytes.length > options.maxImageBytes)
            throw new ImageProviderError("INVALID_IMAGE");
          result.output.push({
            type: "image",
            data: imageBytes.toString("base64"),
            mimeType: imageMediaType(imageBytes),
          });
        }
      } catch (error) {
        const code =
          error instanceof ImageProviderError
            ? error.code
            : requestOptions?.signal?.aborted
              ? "ABORTED"
              : timeout.aborted
                ? "TIMEOUT"
                : fallbackCode;
        const reason = error instanceof ImageProviderError ? error.message : error;
        const message =
          reason === code ? undefined : getErrorReason(reason, [requestOptions?.apiKey ?? ""]);
        options.onFailure?.({
          stage,
          code,
          ...(httpStatus !== undefined ? { httpStatus } : {}),
          ...(message ? { message } : {}),
        });
        result.stopReason = requestOptions?.signal?.aborted ? "aborted" : "error";
        result.errorMessage = message ?? "图片服务请求或结果读取失败。";
      }
      return result;
    },
  };
}

/**
 * 校验图片输入，并按冻结的服务商请求为画布预检或实际发送构造请求。
 * @param input - 冻结的请求参数、本次载荷、有序图片及业务容量上限。
 * @returns 包含端点、编码和请求体的发送描述。此函数没有外部副作用。
 * @throws {ImageProviderError} 操作、图片编码、格式、容量或模型规格无效时拒绝。
 */
export function prepareImageProviderRequest(input: {
  resolved: ResolvedImageRequest;
  payload: Record<string, unknown>;
  images: readonly ImageContent[];
  maxInputBytes: number;
}): PreparedImageProviderRequest {
  if ((input.resolved.operation !== "text-to-image") !== Boolean(input.images.length))
    throw new ImageProviderError("INVALID_REQUEST", "图片输入与本次操作不匹配。");
  if (typeof input.payload["prompt"] !== "string" || !input.payload["prompt"].trim())
    throw new ImageProviderError("INVALID_REQUEST", "图片提示词不能为空。");
  return getImageProviderAdapter(input.resolved.provider).prepareRequest({
    resolved: input.resolved,
    payload: input.payload,
    images: validateImageInputs(input.images, input.maxInputBytes),
  });
}

/** 有界读取 HTTP 错误中的原始消息，保留尺寸拒绝标识；无法读取时使用 HTTP 状态。 */
async function readHttpFailure(
  response: Response,
  recognizeOutputSize = false,
): Promise<ImageProviderError> {
  let code: ImageProviderFailure["code"] = "HTTP_ERROR";
  let message = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
  try {
    const bytes = await readLimitedBytes(response, 16 * 1024);
    const text = bytes.toString("utf8").trim();
    if (response.headers.get("content-type")?.startsWith("text/plain")) {
      if (text) message = text;
    } else {
      const body: unknown = JSON.parse(text);
      const error = isRecord(body) && isRecord(body["error"]) ? body["error"] : body;
      if (isRecord(error)) {
        if (typeof error["message"] === "string" && error["message"].trim())
          message = error["message"];
        else if (typeof error["error"] === "string" && error["error"].trim())
          message = error["error"];
        if (recognizeOutputSize && [400, 422].includes(response.status)) {
          const parameter = error["param"];
          const errorCode = error["code"];
          if (
            (typeof parameter === "string" &&
              ["size", "ratio", "aspect_ratio", "aspectRatio"].includes(parameter)) ||
            (typeof errorCode === "string" &&
              [
                "invalid_size",
                "unsupported_size",
                "size_not_supported",
                "invalid_aspect_ratio",
                "unsupported_aspect_ratio",
                "aspect_ratio_not_supported",
              ].includes(errorCode.toLowerCase()))
          )
            code = "OUTPUT_SIZE_REJECTED";
        }
      }
    }
  } catch {
    await response.body?.cancel().catch(() => undefined);
  }
  return new ImageProviderError(code, message);
}

/** 将适配器端点挂在配置的 API 根路径下，兼容旧配置中的完整 Images 端点。 */
function imagesEndpoint(baseURL: string, endpointPath: string): URL {
  let endpoint: URL;
  try {
    endpoint = new URL(baseURL);
  } catch {
    throw new ImageProviderError("INVALID_REQUEST");
  }
  const root = endpoint.pathname
    .replace(/\/+$/, "")
    .replace(/\/images\/(?:generations|edits)$/, "");
  endpoint.pathname = `${root}${endpointPath}`;
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint;
}

async function readLimitedBytes(response: Response, limit: number): Promise<Buffer> {
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw new ImageProviderError("RESPONSE_TOO_LARGE");
  }
  if (!response.body) throw new ImageProviderError("EMPTY_RESPONSE");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        throw new ImageProviderError("RESPONSE_TOO_LARGE");
      }
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks, length);
  } finally {
    reader.releaseLock();
  }
}
