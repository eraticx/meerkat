import type { ImageRequest, ImageResult } from "@meerkat/protocol";

const STYLES = {
  cyberpunk: "赛博朋克风格",
  cinematic: "电影质感",
  anime: "日系动漫风格",
  "3d": "3D 手办风格",
  photographic: "写真人像摄影风格",
  retro: "复古插画风格",
};

/** Regeneration uses persisted actual descriptions, applying the frozen style exactly once. */
export function resolveImagePrompt(
  prompt: string,
  request: ImageRequest,
  original?: ImageResult | null,
): string {
  const suffix = original?.request.stylePreset
    ? `\n风格要求：${STYLES[original.request.stylePreset]}`
    : "";
  const base = original
    ? suffix && original.prompt.endsWith(suffix)
      ? original.prompt.slice(0, -suffix.length)
      : original.prompt
    : prompt;
  return request.stylePreset ? `${base}\n风格要求：${STYLES[request.stylePreset]}` : base;
}
