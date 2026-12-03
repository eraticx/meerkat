import type { ImageRequest } from "@meerkat/protocol";

/** 图片创作与历史结果共用的风格名称，键保持与冻结请求一致。 */
export const IMAGE_STYLE_LABELS = {
  cyberpunk: "赛博朋克",
  cinematic: "电影质感",
  anime: "日系动漫",
  "3d": "3D 潮玩手办",
  photographic: "写真人像",
  retro: "复古插画",
} satisfies Record<NonNullable<ImageRequest["stylePreset"]>, string>;

/** 工坊风格卡片只提供提示词风格，不改变模型的输出参数。 */
export const IMAGE_STYLE_PRESETS = [
  { id: "cyberpunk", icon: "🌆", description: "霓虹夜景与机甲未来感" },
  { id: "cinematic", icon: "🎬", description: "胶片颗粒与高级布光" },
  { id: "anime", icon: "🌸", description: "宫崎骏与新海诚清透色彩" },
  { id: "3d", icon: "🧸", description: "粘土泡泡玛特 Q 萌质感" },
  { id: "photographic", icon: "📸", description: "单反大光圈真实人像" },
  { id: "retro", icon: "🎨", description: "童话绘本与丝网版画" },
] as const satisfies readonly {
  id: NonNullable<ImageRequest["stylePreset"]>;
  icon: string;
  description: string;
}[];

/** 灵感词包作为描述文本追加，不代表分辨率或质量参数。 */
export const IMAGE_INSPIRATION_PACKS = [
  { icon: "🌟", text: "逆光丁达尔神光" },
  { icon: "🫧", text: "梦幻景深虚化" },
  { icon: "🌧️", text: "电影感雨夜反光" },
  { icon: "💎", text: "8K 超清细节" },
] as const;
