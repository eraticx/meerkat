import { agnesVideoAdapter } from "./agnes-videos.js";
import { miniMaxVideoAdapter } from "./minimax-videos.js";
import { mxAiVideoAdapter } from "./mx-ai-videos.js";
import type { VideoProviderAdapter, VideoProviderKind } from "./video-provider-types.js";

const adapters: Record<VideoProviderKind, VideoProviderAdapter> = {
  agnes: agnesVideoAdapter,
  minimax: miniMaxVideoAdapter,
  "mx-ai": mxAiVideoAdapter,
};

/** 按供应商配置选择适配器。模型身份、凭证和画布执行由调用方管理。 */
export function getVideoProviderAdapter(provider: VideoProviderKind): VideoProviderAdapter {
  return adapters[provider];
}
