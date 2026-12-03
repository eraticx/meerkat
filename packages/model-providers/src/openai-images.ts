import { createImageMultipart } from "./image-input.js";
import { resolveImageModelPreset } from "./image-model-presets.js";
import {
  ImageProviderError,
  type ImageAspectRatio,
  type ImageModelLimits,
  type ImageModelPreset,
  type ImageModelSpecification,
  type ImageOperation,
  type ImageProviderStrategy,
  type ImageQuality,
} from "./image-provider-types.js";

interface OpenAIImageSpec {
  readonly sizes: Readonly<Partial<Record<ImageAspectRatio, string>>>;
  readonly defaultCanvasSizes?: readonly string[];
  readonly otherSizes: readonly string[];
  readonly imageCapabilities: readonly ImageOperation[];
  readonly qualities?: readonly ImageQuality[];
  readonly maxCount: number;
  readonly pixelSizePolicy: "fixed" | "flexible" | "compatible";
  readonly limits: ImageModelLimits & { readonly maxPromptCharacters: number };
}

const generations = {
  protocol: "openai-generations-v1",
  endpointPath: "/images/generations",
  encoding: "json",
} as const;
const edits = {
  protocol: "openai-edits-v1",
  endpointPath: "/images/edits",
  encoding: "multipart",
} as const;

const baseImageSpec: OpenAIImageSpec = {
  sizes: { "1:1": "1024x1024", "16:9": "1536x1024", "9:16": "1024x1536" },
  otherSizes: ["auto"],
  imageCapabilities: ["text-to-image", "image-edit"],
  maxCount: 10,
  pixelSizePolicy: "fixed",
  limits: {
    maxInputImages: null,
    maxInputBytes: null,
    maxPromptCharacters: 32_000,
    mediaTypes: ["image/png", "image/jpeg", "image/webp"],
    squareInputOnly: false,
    inputBytesExclusive: false,
  },
};
const gptImageQualities = ["auto", "low", "medium", "high"] as const;
const gptImageSpec: OpenAIImageSpec = {
  ...baseImageSpec,
  defaultCanvasSizes: Object.values(baseImageSpec.sizes),
  qualities: gptImageQualities,
};
const flexibleGptImageSpec: OpenAIImageSpec = { ...gptImageSpec, pixelSizePolicy: "flexible" };
const gptImage25VariantSpec: OpenAIImageSpec = {
  ...flexibleGptImageSpec,
  qualities: [...gptImageQualities, "xhigh", "max"],
};
const gptImage26Models = [
  { modelId: "gpt-image-2.6-flare", name: "GPT Image 2.6 Flare" },
  { modelId: "gpt-image-2.6-sunburst", name: "GPT Image 2.6 Sunburst" },
  { modelId: "gpt-image-2.6", name: "GPT Image 2.6" },
];
const gptImage26Spec: OpenAIImageSpec = {
  ...gptImage25VariantSpec,
  // 保留官方推荐的三组尺寸，并提供精确的横屏 16:9 和竖屏 9:16。
  defaultCanvasSizes: [...Object.values(baseImageSpec.sizes), "1536x864", "864x1536"],
};
const compatibleImageSpec: OpenAIImageSpec = { ...baseImageSpec, pixelSizePolicy: "compatible" };
const dallE3Spec: OpenAIImageSpec = {
  ...baseImageSpec,
  sizes: { "1:1": "1024x1024", "16:9": "1792x1024", "9:16": "1024x1792" },
  otherSizes: [],
  imageCapabilities: ["text-to-image"],
  maxCount: 1,
  limits: { ...baseImageSpec.limits, maxPromptCharacters: 4_000 },
};
const dallE2Spec: OpenAIImageSpec = {
  ...baseImageSpec,
  sizes: { "1:1": "1024x1024" },
  otherSizes: ["256x256", "512x512"],
  limits: {
    maxInputImages: 1,
    maxInputBytes: 4 * 1024 * 1024,
    maxPromptCharacters: 1_000,
    mediaTypes: ["image/png"],
    squareInputOnly: true,
    inputBytesExclusive: true,
  },
};

function openAIImageSpec(modelId: string): OpenAIImageSpec {
  const name = modelId.trim().split("/").at(-1);
  if (name === "dall-e-2") return dallE2Spec;
  if (name === "dall-e-3") return dallE3Spec;
  const variant = name?.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  if (gptImage26Models.some(({ modelId }) => modelId === variant)) return gptImage26Spec;
  if (variant === "gpt-image-2.5-flare" || variant === "gpt-image-2.5-sunburst")
    return gptImage25VariantSpec;
  if (variant === "gpt-image-2" || variant === "gpt-image-2.5") return flexibleGptImageSpec;
  if (variant && /^gpt-image-1(?:\.5|-mini)?$/.test(variant)) return gptImageSpec;
  return compatibleImageSpec;
}

/** 校验保存与发送使用的 OpenAI 像素尺寸。未知兼容模型的可用尺寸由用户配置。 */
function validateOpenAIPixelSize(spec: OpenAIImageSpec, size: string): void {
  const match = /^([1-9]\d{0,8})x([1-9]\d{0,8})$/.exec(size);
  if (!match)
    throw new ImageProviderError("INVALID_REQUEST", "请输入有效的像素宽高，例如 1536×864。");
  if (Object.values(spec.sizes).includes(size) || spec.otherSizes.includes(size)) return;
  if (spec.pixelSizePolicy === "fixed")
    throw new ImageProviderError("INVALID_REQUEST", "图片尺寸不符合模型要求。");

  const width = Number(match[1]);
  const height = Number(match[2]);
  const pixels = width * height;
  if (spec.pixelSizePolicy === "compatible") {
    if (pixels > 80_000_000)
      throw new ImageProviderError("INVALID_REQUEST", "图片尺寸不能超过 8000 万像素。");
    return;
  }
  if (
    width % 16 === 0 &&
    height % 16 === 0 &&
    Math.max(width, height) <= 3840 &&
    Math.max(width, height) <= 3 * Math.min(width, height) &&
    pixels >= 655_360 &&
    pixels <= 8_294_400
  )
    return;
  throw new ImageProviderError(
    "INVALID_REQUEST",
    "宽高须为 16 的倍数，单边最大 3840 像素，宽高比须在 1:3 到 3:1 之间，总像素数须在 655,360 到 8,294,400 之间。",
  );
}

/** 从同一适配器规格投影模型目录和运行时使用的能力与输出选项。 */
function describeSpecification(spec: OpenAIImageSpec): ImageModelSpecification {
  return {
    imageCapabilities: spec.imageCapabilities,
    aspectRatios: Object.keys(spec.sizes) as ImageAspectRatio[],
    resolutions: [],
    ...(spec.qualities ? { qualities: spec.qualities } : {}),
    ...(spec.defaultCanvasSizes ? { defaultCanvasSizes: spec.defaultCanvasSizes } : {}),
  };
}

function describePreset(preset: Pick<ImageModelPreset, "modelId" | "name">): ImageModelPreset {
  return { ...preset, ...describeSpecification(openAIImageSpec(preset.modelId)) };
}

const legacyPresets = [
  { modelId: "gpt-image-2.5", name: "GPT Image 2.5" },
  { modelId: "gpt-image-1", name: "GPT Image 1" },
  { modelId: "dall-e-3", name: "DALL·E 3" },
  { modelId: "dall-e-2", name: "DALL·E 2" },
].map(describePreset);
const additionalGptImagePresets = [
  { modelId: "gpt-image-2.5-flare", name: "GPT Image 2.5 Flare" },
  { modelId: "gpt-image-2.5-sunburst", name: "GPT Image 2.5 Sunburst" },
  { modelId: "gpt-image-2", name: "GPT Image 2" },
  { modelId: "gpt-image-1.5", name: "GPT Image 1.5" },
  { modelId: "gpt-image-1-mini", name: "GPT Image 1 Mini" },
].map(describePreset);
const presets: readonly ImageModelPreset[] = [
  ...gptImage26Models.map(describePreset),
  ...additionalGptImagePresets,
  ...legacyPresets,
];

/** OpenAI 按所用模型规格限制输入；文生图使用 Generations，图片编辑使用 Edits。 */
export const openAIImageStrategy: ImageProviderStrategy = {
  presets,
  fallbackSpecification: describeSpecification(compatibleImageSpec),
  describeModel: (input) => {
    // 过去可将自定义 ID 映射到旧规格。新增目录项后仍识别该关联。
    const usesLegacyProfile = legacyPresets.some(({ modelId }) => modelId === input.profileId);
    const preset = resolveImageModelPreset(usesLegacyProfile ? legacyPresets : presets, input);
    const spec = openAIImageSpec(preset?.modelId ?? input.modelId);
    return {
      ...input,
      provider: "openai",
      preset,
      ...describeSpecification(spec),
      ...(spec.defaultCanvasSizes ? { legacySizesByAspectRatio: spec.sizes } : {}),
      defaults: spec.qualities ? { quality: "auto" } : {},
      defaultSource: "provider",
      limits: spec.limits,
    };
  },
  resolvePixelSize: ({ modelId, profileId }, size) => {
    validateOpenAIPixelSize(openAIImageSpec(profileId ?? modelId), size);
    return { size };
  },
  resolveOutput: ({ model, operation, aspectRatio, quality }) => {
    const spec = openAIImageSpec(model.profileId ?? model.modelId);
    const size = aspectRatio && spec.sizes[aspectRatio];
    return {
      protocol: operation === "image-edit" ? edits.protocol : generations.protocol,
      outputOptions: { ...(size ? { size } : {}), ...(quality ? { quality } : {}) },
    };
  },
  defaultAspectRatioOptions: () => ({}),
  prepareRequest: ({ resolved, payload, images }) => {
    const spec = openAIImageSpec(resolved.profileId ?? resolved.modelId);
    const { limits } = spec;
    const prompt = payload["prompt"];
    if (
      typeof prompt !== "string" ||
      !prompt.trim() ||
      [...prompt].length > limits.maxPromptCharacters
    )
      throw new ImageProviderError(
        "INVALID_REQUEST",
        `图片提示词不能为空，且不能超过 ${limits.maxPromptCharacters} 个字符。`,
      );
    const count = payload["n"];
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > spec.maxCount)
      throw new ImageProviderError("INVALID_REQUEST", "图片数量不符合模型要求。");
    const size = payload["size"];
    if (size !== undefined) {
      if (typeof size !== "string")
        throw new ImageProviderError("INVALID_REQUEST", "图片尺寸不符合模型要求。");
      if (!spec.otherSizes.includes(size)) validateOpenAIPixelSize(spec, size);
    }
    if (resolved.protocol === generations.protocol)
      return {
        endpointPath: generations.endpointPath,
        encoding: generations.encoding,
        body: JSON.stringify(payload),
      };
    if (
      images.some(
        ({ image }) => !baseImageSpec.limits.mediaTypes.some((type) => type === image.mimeType),
      )
    )
      throw new ImageProviderError(
        "INVALID_REQUEST",
        "OpenAI 图片编辑仅支持 PNG、JPEG 或 WebP 图片。",
      );
    if (
      limits.squareInputOnly &&
      (images.length !== limits.maxInputImages ||
        images.some(
          ({ image, bytes }) =>
            !limits.mediaTypes.some((type) => type === image.mimeType) ||
            (limits.maxInputBytes !== null && bytes.length >= limits.maxInputBytes) ||
            bytes.length < 24 ||
            bytes.readUInt32BE(16) !== bytes.readUInt32BE(20),
        ))
    )
      throw new ImageProviderError(
        "INVALID_REQUEST",
        "DALL·E 2 编辑需要一张小于 4 MiB 的正方形 PNG 图片。",
      );
    return {
      endpointPath: edits.endpointPath,
      encoding: edits.encoding,
      body: createImageMultipart(payload, images),
    };
  },
};
