import { getVideoProviderAdapter, VideoProviderError } from "@meerkat/model-providers";
import {
  getVideoModelEndpoint,
  type ModelProviderModel,
  type VideoProvider,
} from "@meerkat/protocol";

/** 校验视频连接能构造供应商请求，不读取凭证以外的数据或访问网络。 */
export function hasValidVideoConnection(
  provider: VideoProvider,
  credential: { baseURL: string; apiKey?: string | undefined },
): boolean {
  if (!credential.apiKey?.trim() || /[\r\n]/u.test(credential.apiKey)) return false;
  try {
    getVideoProviderAdapter(provider).resolveEndpoint(credential.baseURL);
    return true;
  } catch (error) {
    if (error instanceof VideoProviderError) return false;
    throw error;
  }
}

/** 由服务商及关联 ID 解析内置规格。缺少适配器或匹配规格时返回 undefined。 */
export function describeConfiguredVideoModel(
  provider: VideoProvider | undefined,
  model: Pick<ModelProviderModel, "endpointType" | "modelId" | "videoProfileId">,
) {
  if (provider && model.endpointType === getVideoModelEndpoint(provider))
    return getVideoProviderAdapter(provider).describeModel(model.videoProfileId ?? model.modelId);
  return undefined;
}
