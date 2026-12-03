import type { ImageContent } from "@earendil-works/pi-ai";
import type { Buffer } from "node:buffer";

/** 用户显式选择的图片服务商。 */
export type ImageProviderKind = "agnes" | "openai";
export type ImageOperation = "text-to-image" | "image-to-image" | "image-edit";
/** 调用与历史快照共用的服务商协议标识。 */
export type ImageRequestProtocol =
  "agnes-generations-v1" | "openai-generations-v1" | "openai-edits-v1";

export type ImageAspectRatio = "1:1" | "3:4" | "4:3" | "16:9" | "9:16" | "2:3" | "3:2" | "21:9";
export type ImageResolution = "1K" | "2K" | "3K" | "4K";
/** 渲染清晰度由适配器按模型校验。 */
export type ImageQuality = "auto" | "low" | "medium" | "high" | "xhigh" | "max";
type ImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

/** 已冻结的服务商输出参数。 */
export interface ImageOutputOptions {
  readonly size?: string | undefined;
  readonly ratio?: ImageAspectRatio | undefined;
  readonly quality?: ImageQuality | undefined;
}

/** 请求可用的输出设置，适配器负责校验并映射至供应商参数。 */
export interface ImageOutputParameters {
  readonly aspectRatio?: ImageAspectRatio | undefined;
  readonly resolution?: ImageResolution | undefined;
  readonly quality?: ImageQuality | undefined;
}

/** 适配器提供的图片能力及输出选项，供模型规格卡展示。 */
export interface ImageModelSpecification {
  readonly imageCapabilities: readonly ImageOperation[];
  readonly aspectRatios: readonly ImageAspectRatio[];
  readonly resolutions: readonly ImageResolution[];
  /** 仅具备独立渲染清晰度参数的模型提供。 */
  readonly qualities?: readonly ImageQuality[];
  /** 画布可继承的有序像素尺寸，首项用于新节点。 */
  readonly defaultCanvasSizes?: readonly string[];
}

/** 内置图片模型目录项，包含展示名称和规格。 */
export interface ImageModelPreset extends ImageModelSpecification {
  readonly modelId: string;
  readonly name: string;
}

/** 实际请求模型和可选的同服务商校验规格。 */
export interface ImageModelIdentity {
  readonly modelId: string;
  readonly profileId?: string | undefined;
}

/** 本地已知的供应商限制，null 表示没有额外的已知上限。 */
export interface ImageModelLimits {
  readonly maxInputImages: number | null;
  readonly maxInputBytes: number | null;
  readonly maxPromptCharacters: number | null;
  readonly mediaTypes: readonly ImageMediaType[];
  readonly squareInputOnly: boolean;
  readonly inputBytesExclusive: boolean;
}

/** 模型能力上限与调用规格，供配置校验、目录和请求准备共用。 */
export interface ImageModelDescription extends ImageModelIdentity, Omit<ImageModelPreset, "name"> {
  readonly provider: ImageProviderKind;
  readonly preset: ImageModelPreset | undefined;
  /** 旧画布比例选项对应的请求尺寸，用于启用内置列表后续用旧草稿。 */
  readonly legacySizesByAspectRatio?: Readonly<Partial<Record<ImageAspectRatio, string>>>;
  readonly defaults: ImageOutputParameters;
  readonly defaultSource: "adapter" | "provider";
  readonly limits: ImageModelLimits;
}

/** 已配置的有效规格、明确操作和本次输出设置。 */
export interface ImageRequestSelection extends ImageOutputParameters {
  readonly model: ImageModelDescription;
  readonly operation: ImageOperation;
  /** 以 WIDTHxHEIGHT 指定输出尺寸，优先于比例和档位。 */
  readonly pixelSize?: string | undefined;
}

/** 一次调用的非敏感执行参数，保留真实模型 ID 与所用校验规格。 */
export interface ResolvedImageRequest extends ImageModelIdentity {
  readonly provider: ImageProviderKind;
  readonly operation: ImageOperation;
  readonly protocol: ImageRequestProtocol;
  readonly outputOptions: ImageOutputOptions;
}

/** 显式指定发送路径及编码，multipart 的边界由传输层生成。 */
export type PreparedImageProviderRequest =
  | { readonly endpointPath: string; readonly encoding: "json"; readonly body: string }
  | { readonly endpointPath: string; readonly encoding: "multipart"; readonly body: FormData };

/** 经公共层验证的图片，供 JSON Data URI 或 multipart 请求构造复用。 */
export interface ValidatedImageInput {
  readonly image: ImageContent;
  readonly bytes: Buffer;
}

/** 图片供应商策略，为公共执行器提供规格、路由和请求编码。 */
export interface ImageProviderAdapter {
  readonly presets: readonly ImageModelPreset[];
  /** 未匹配到预设时，目录可展示的通用兼容规格。 */
  readonly fallbackSpecification?: ImageModelSpecification;
  /** 返回指定模型的预设或通用规格。已配置的关联无效时抛出 InvalidImageModelProfileError。 */
  describeModel(input: ImageModelIdentity): ImageModelDescription;
  /**
   * 把像素尺寸转换为服务商输出参数，保存设置和准备请求时共用。
   * @param model 请求的模型及其规格关联。
   * @param size 规范化的 WIDTHxHEIGHT。
   * @returns 可直接用于该服务商的输出参数。
   * @throws {ImageProviderError} 尺寸格式或模型规格不匹配。
   */
  resolvePixelSize(model: ImageModelIdentity, size: string): ImageOutputOptions;
  /** 校验有效规格和操作，冻结本次请求。规格或参数不兼容时抛出 ImageProviderError。 */
  resolveRequest(input: ImageRequestSelection): ResolvedImageRequest;
  /** 将 v1 历史参数转换为取消显式比例后应有的输出设置。 */
  defaultAspectRatioOptions(outputOptions: ImageOutputOptions): ImageOutputOptions;
  /** 使用本适配器解析的请求及已验证的来源构造请求。载荷或图片不兼容时抛出 ImageProviderError。 */
  prepareRequest(input: {
    readonly resolved: ResolvedImageRequest;
    readonly payload: Record<string, unknown>;
    readonly images: readonly ValidatedImageInput[];
  }): PreparedImageProviderRequest;
}

/** 供应商实现参数映射，注册时接入统一的规格校验。 */
export interface ImageProviderStrategy extends Omit<ImageProviderAdapter, "resolveRequest"> {
  /** 将已校验的操作和原有预设映射到供应商协议及参数。 */
  resolveOutput(
    input: Omit<ImageRequestSelection, "pixelSize">,
  ): Pick<ResolvedImageRequest, "protocol" | "outputOptions">;
}

/** 保留失败阶段、错误码、HTTP 状态及脱敏原因，不传递完整响应或堆栈。 */
export interface ImageProviderFailure {
  readonly stage: "request" | "response" | "download";
  readonly code:
    | "INVALID_REQUEST"
    | "HTTP_ERROR"
    | "OUTPUT_SIZE_REJECTED"
    | "TIMEOUT"
    | "ABORTED"
    | "NETWORK_ERROR"
    | "INVALID_RESPONSE"
    | "INVALID_IMAGE"
    | "RESPONSE_TOO_LARGE"
    | "EMPTY_RESPONSE"
    | "REQUEST_FAILED";
  readonly httpStatus?: number;
  readonly message?: string;
}

/** 内部请求与传输异常统一携带错误码，在公共失败出口脱敏。 */
export class ImageProviderError extends Error {
  public constructor(
    public readonly code: ImageProviderFailure["code"],
    message: string = code,
  ) {
    super(message);
    this.name = "ImageProviderError";
  }
}

/** 校验 HTTP JSON 数据的对象边界，不接受数组或 null。 */
export function isImageRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
