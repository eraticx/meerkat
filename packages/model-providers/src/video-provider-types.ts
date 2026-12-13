import type { Buffer } from "node:buffer";

export type VideoProviderKind = "openai" | "minimax-h3";
export type VideoOperation = "text-to-video" | "first-frame-to-video";
export type VideoAspectRatio = "16:9" | "9:16" | "4:3" | "3:4" | "1:1" | "21:9";
export type VideoResolution = "480P" | "720P" | "768P" | "1080P" | "2K";

/** 画布支持的 PNG 首帧限制，字节、宽高和宽高比均包含边界。 */
export interface VideoFirstFrameLimits {
  readonly mediaType: "image/png";
  readonly maxBytes: number;
  readonly minDimension: number;
  readonly maxDimension: number;
  readonly aspectRatio?: { readonly min: number; readonly max: number };
}

/** 原生模型的内置规格，业务层用同一份值校验并投影目录。 */
export interface VideoModelDescription {
  readonly modelId: string;
  readonly name: string;
  readonly operations: readonly VideoOperation[];
  readonly durationSeconds: {
    readonly min: number;
    readonly max: number;
    readonly default: number;
  };
  readonly aspectRatios: readonly VideoAspectRatio[];
  readonly defaultAspectRatio: VideoAspectRatio;
  /** 默认分辨率；未声明可选列表时为固定分辨率。 */
  readonly resolution: VideoResolution;
  readonly resolutions?: readonly VideoResolution[];
  readonly maxPromptCharacters?: number;
  readonly firstFrame?: VideoFirstFrameLimits;
}

/** 实际输入由业务层解析，适配器将其转换为上游协议。 */
export type VideoGenerationInput = {
  readonly modelId: string;
  /** 中转模型使用的内置规格 ID，省略时按 modelId 确定规格。 */
  readonly profileId?: string | undefined;
  readonly prompt: string;
  /** 已按模型规格解析的参数。适配器只发送所选格式对应的字段。 */
  readonly format: "seconds-size" | "duration-resolution" | "minimax-h3";
  readonly durationSeconds: number;
  readonly size?: string;
  readonly resolution?: VideoResolution;
  readonly aspectRatio?: VideoAspectRatio;
  readonly seed?: number;
} & (
  | { readonly operation: "text-to-video" }
  | { readonly operation: "first-frame-to-video"; readonly firstFrame: Uint8Array }
);

/** 查询标识与可选的上游任务校验标识，可以持久化用于续查。 */
export interface VideoTaskHandle {
  readonly id: string;
  readonly taskId?: string | undefined;
}

/** 已编码的创建请求；JSON 走普通正文，首帧模式使用 multipart 上传参考图。 */
export type VideoPreparedRequest =
  | { readonly kind: "json"; readonly body: string }
  | {
      readonly kind: "multipart";
      readonly fields: Readonly<Record<string, string>>;
      readonly reference?: {
        readonly fileName: string;
        readonly mediaType: string;
        readonly data: Uint8Array;
      };
    };

/** 已完成任务的读取来源：上游给出的直链，或由客户端按任务 ID 构造的下载端点。 */
export interface VideoResultSource {
  readonly handle: VideoTaskHandle;
  readonly url: string | null;
}

/** 上游公开任务状态的规范化投影。下载链接仅交给本次结果读取。 */
export type VideoTaskObservation = { readonly progress: number | null } & (
  | { readonly status: "queued" | "running" | "failed" }
  | { readonly status: "succeeded"; readonly downloadUrl: string | null }
);

/** 供应商连接及中转模型采用的内置规格，用于构建后续状态查询。 */
export interface VideoProviderConnection {
  readonly baseURL: string;
  readonly apiKey: string;
  readonly profileId?: string | undefined;
}

/** 一条冻结连接上的提交、续查和结果读取。调度、重试及发布由调用方管理。 */
export interface VideoProviderClient {
  readonly endpoint: string;
  /** 两次常规状态查询之间的等待时长，单位毫秒。 */
  readonly pollIntervalMs: number;
  /** 发送一次已准备的创建请求，返回用于续查的标识。 */
  submit(request: VideoPreparedRequest, signal?: AbortSignal): Promise<VideoTaskHandle>;
  /** 用提交时的接口模型 ID 查询原任务，返回公开状态和已完成结果的地址。 */
  retrieve(
    modelId: string,
    handle: VideoTaskHandle,
    signal?: AbortSignal,
  ): Promise<VideoTaskObservation>;
  /** 有界读取已完成任务的结果字节；url 为空时由客户端使用原任务下载端点。 */
  download(source: VideoResultSource, maxBytes: number, signal?: AbortSignal): Promise<Buffer>;
}

/** 视频供应商策略。请求准备没有网络副作用。 */
export interface VideoProviderAdapter {
  readonly presets: readonly VideoModelDescription[];
  /** 自定义模型可用的首帧限制。原生模型使用各自预设中的限制。 */
  readonly firstFrame?: VideoFirstFrameLimits;
  /** 按内置模型 ID 返回供应商规格，未知 ID 返回 undefined。 */
  describeModel(profileId: string): VideoModelDescription | undefined;
  /** 校验本次请求并编码，参数不兼容时抛出 VideoProviderError。 */
  prepareRequest(input: VideoGenerationInput): VideoPreparedRequest;
  /** 在配置的 API 根地址追加创建资源路径，供参数校验和恢复比对。 */
  resolveEndpoint(baseURL: string): string;
  /** 从已验证的供应商连接和可选规格映射创建任务客户端。 */
  createClient(connection: VideoProviderConnection): VideoProviderClient;
}
