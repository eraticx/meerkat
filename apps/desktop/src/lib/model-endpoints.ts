import {
  AGNES_VIDEO_BASE_URL,
  MINIMAX_VIDEO_BASE_URL,
  MX_AI_VIDEO_BASE_URL,
  getVideoModelEndpoint,
  modelProviderEndpointTypes,
} from "@meerkat/protocol";
import type {
  ImageProvider,
  ImageQuality,
  ModelEndpointType,
  ModelProvider,
  ModelProviderModel,
  ModelProviderType,
  VideoProvider,
} from "@meerkat/protocol";
import { t } from "./i18n";

/** Provider category labels shared by creation, editing and provider lists. */
export const modelProviderTypeLabels: Record<ModelProviderType, string> = {
  chat: "文本模型",
  image: "图片模型",
  video: "视频模型",
};

/** 图片服务商显示名称；键与协议枚举一致。 */
export const imageProviderLabels: Record<ImageProvider, string> = {
  agnes: "Agnes",
  openai: "OpenAI",
};

/** 视频模型设置中显示的供应商名称。 */
export const videoProviderLabels: Record<VideoProvider, string> = {
  agnes: "Agnes",
  minimax: "MiniMax",
  "mx-ai": "MX-AI",
};

/** 为新连接填充对应服务商的官方 API 根地址。 */
export const videoProviderBaseUrls: Record<VideoProvider, string> = {
  agnes: AGNES_VIDEO_BASE_URL,
  minimax: MINIMAX_VIDEO_BASE_URL,
  "mx-ai": MX_AI_VIDEO_BASE_URL,
};

/** GPT Image 清晰度在画布和模型规格卡中使用同一组显示名。 */
export const imageQualityLabels: Record<ImageQuality, string> = {
  auto: "自动",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
};

/** 新模型的默认端点由提供商类型及视频服务商决定。 */
export function defaultModelEndpoint(
  provider: Pick<ModelProvider, "type" | "videoProvider">,
): ModelEndpointType {
  return provider.type === "video"
    ? getVideoModelEndpoint(provider.videoProvider)
    : modelProviderEndpointTypes[provider.type][0];
}

/** Stable labels shared by model configuration and configured-model lists. */
export const modelEndpointLabels: Record<ModelEndpointType, string> = {
  "openai-compatible": "OpenAI Chat Completions",
  "openai-response": "OpenAI Responses",
  anthropic: "Anthropic Messages",
  google: "Gemini",
  "openai-images": "图片模型",
  "openai-videos": "OpenAI-compatible Videos",
  "agnes-videos": "Agnes Videos",
  "minimax-videos": "MiniMax Videos",
  "mx-ai-videos": "MX-AI Videos",
};

/**
 * 返回面向用户的模型类型；图片服务商单独显示，避免内部端点名被误认为模型品牌。
 * @param endpointType - 已保存的内部协议类型。
 * @param imageProvider - 提供商选定的图片服务商；非图片类型使用通用端点标签。
 * @returns 本地化类型名称，已知图片服务商时附带其名称。
 */
export function formatModelEndpointLabel(
  endpointType: ModelEndpointType,
  imageProvider?: ImageProvider,
): string {
  const label = t(modelEndpointLabels[endpointType]);
  return endpointType === "openai-images" && imageProvider
    ? `${imageProviderLabels[imageProvider]} · ${label}`
    : label;
}

/**
 * Disambiguates equal labels within a provider while keeping ordinary model names concise.
 * @param model - Model being displayed in a picker.
 * @param models - Models under the same provider, used to detect equal names.
 * @returns The label, with its endpoint type appended only when another model has that name.
 */
export function formatModelLabel(
  model: ModelProviderModel,
  models: readonly ModelProviderModel[],
): string {
  return models.some((candidate) => candidate.id !== model.id && candidate.label === model.label)
    ? `${model.label} · ${t(modelEndpointLabels[model.endpointType])}`
    : model.label;
}
