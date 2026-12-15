import { miniMaxH3VideoAdapter } from "./minimax-h3-videos.js";
import { openAIVideosAdapter } from "./openai-videos.js";
import type { VideoProviderAdapter, VideoProviderKind } from "./video-provider-types.js";

const adapters: Record<VideoProviderKind, VideoProviderAdapter> = {
  openai: openAIVideosAdapter,
  "minimax-h3": miniMaxH3VideoAdapter,
};

/** 按供应商配置选择适配器。模型身份、凭证和画布执行由调用方管理。 */
export function getVideoProviderAdapter(provider: VideoProviderKind): VideoProviderAdapter {
  return adapters[provider];
}
