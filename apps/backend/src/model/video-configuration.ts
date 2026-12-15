import { getVideoProviderAdapter, VideoProviderError } from "@meerkat/model-providers";
import {
  canvasVideoSpecificationSchema,
  defaultVideoOptions,
  type CanvasVideoSpecification,
  type ModelProviderModel,
  type VideoModelEndpoint,
} from "@meerkat/protocol";

/** 按模型的实际端点选择适配器，提供商只共享连接。 */
export function videoAdapterForEndpoint(endpoint: VideoModelEndpoint) {
  return getVideoProviderAdapter(endpoint === "openai-videos" ? "openai" : "minimax-h3");
}

/** 两个视频端点共用 HTTPS 和凭证约束。只检查本地配置，不访问上游。 */
export function hasValidVideoConnection(credential: {
  baseURL: string;
  apiKey?: string | undefined;
}): boolean {
  if (!credential.apiKey?.trim() || /[\r\n]/u.test(credential.apiKey)) return false;
  try {
    videoAdapterForEndpoint("openai-videos").resolveEndpoint(credential.baseURL);
    return true;
  } catch (error) {
    if (error instanceof VideoProviderError) return false;
    throw error;
  }
}

/** 解析模型的端点、规格和首帧限制。缺少原生预设或端点字段冲突时返回 undefined。 */
export function describeConfiguredVideoModel(
  model: Pick<ModelProviderModel, "endpointType" | "modelId" | "videoProfileId" | "videoOptions">,
): CanvasVideoSpecification | undefined {
  const { endpointType, modelId, videoProfileId, videoOptions } = model;
  if (endpointType === "openai-videos" && !videoProfileId) {
    const options = videoOptions ?? defaultVideoOptions();
    const firstFrame = videoAdapterForEndpoint(endpointType).firstFrame;
    return {
      modelId,
      name: modelId,
      ...options,
      ...(options.operations.includes("first-frame-to-video") && firstFrame ? { firstFrame } : {}),
    };
  }
  if (endpointType !== "minimax-h3-videos" || videoOptions) return undefined;
  const preset = videoAdapterForEndpoint(endpointType).describeModel(videoProfileId ?? modelId);
  return preset && canvasVideoSpecificationSchema.parse({ ...preset, format: "minimax-h3" });
}
