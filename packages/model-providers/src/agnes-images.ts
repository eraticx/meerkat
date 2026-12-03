import { resolveImageModelPreset } from "./image-model-presets.js";
import {
  ImageProviderError,
  type ImageAspectRatio,
  type ImageModelPreset,
  type ImageOutputOptions,
  type ImageProviderStrategy,
} from "./image-provider-types.js";

// 当前 Agnes 的 1K 宽高。协议包中用于读取 v1 历史的尺寸表独立保留。
const baseDimensions = {
  "1:1": [1024, 1024],
  "3:4": [864, 1152],
  "4:3": [1152, 864],
  "16:9": [1312, 736],
  "9:16": [736, 1312],
  "2:3": [832, 1248],
  "3:2": [1248, 832],
  "21:9": [1568, 672],
} as const;
const aspectRatios = Object.keys(baseDimensions) as ImageAspectRatio[];
const resolutions = ["1K", "2K", "3K", "4K"] as const;
const pixelSizes = new Map<string, ImageOutputOptions>();
for (const ratio of aspectRatios) {
  const [width, height] = baseDimensions[ratio];
  for (const size of resolutions) {
    const scale = Number(size[0]);
    pixelSizes.set(`${width * scale}x${height * scale}`, { size, ratio });
  }
}
const imageCapabilities = ["text-to-image", "image-to-image", "image-edit"] as const;
const defaults = { resolution: "1K" } as const;
const presets: readonly ImageModelPreset[] = [
  {
    modelId: "agnes-image-2.5-flash",
    name: "Agnes Image 2.5 Flash",
    imageCapabilities,
    aspectRatios,
    resolutions,
  },
  {
    modelId: "agnes-image-2.1-flash",
    name: "Agnes Image 2.1 Flash",
    imageCapabilities,
    aspectRatios,
    resolutions,
  },
];

/** Agnes 的生成、参考图转换和原图编辑均使用 Generations JSON，一次请求生成一项。 */
export const agnesImageStrategy: ImageProviderStrategy = {
  presets,
  describeModel: (input) => ({
    ...input,
    provider: "agnes",
    preset: resolveImageModelPreset(presets, input),
    imageCapabilities,
    aspectRatios,
    resolutions,
    defaults,
    defaultSource: "adapter",
    limits: {
      maxInputImages: null,
      maxInputBytes: null,
      maxPromptCharacters: null,
      mediaTypes: ["image/png", "image/jpeg", "image/webp", "image/gif"],
      squareInputOnly: false,
      inputBytesExclusive: false,
    },
  }),
  resolvePixelSize: (_model, size) => {
    const options = pixelSizes.get(size);
    if (!options)
      throw new ImageProviderError(
        "INVALID_REQUEST",
        "Agnes 仅支持原生比例和档位对应的像素尺寸，例如 1024×1024 或 1312×736。",
      );
    return { ...options };
  },
  resolveOutput: ({ aspectRatio, resolution }) => ({
    protocol: "agnes-generations-v1",
    outputOptions: {
      size: resolution ?? defaults.resolution,
      ...(aspectRatio ? { ratio: aspectRatio } : {}),
    },
  }),
  defaultAspectRatioOptions: ({ size }) => (size === undefined ? {} : { size }),
  prepareRequest: ({ payload, images }) => {
    const size = payload["size"] ?? defaults.resolution;
    const ratio = payload["ratio"];
    if (
      !resolutions.some((value) => value === size) ||
      (ratio !== undefined && !aspectRatios.some((value) => value === ratio))
    )
      throw new ImageProviderError("INVALID_REQUEST", "Agnes 输出档位或比例无效。");
    return {
      endpointPath: "/images/generations",
      encoding: "json",
      body: JSON.stringify({
        model: payload["model"],
        prompt: payload["prompt"],
        size,
        ...(ratio ? { ratio } : {}),
        ...(images.length
          ? {
              extra_body: {
                image: images.map(({ image }) => `data:${image.mimeType};base64,${image.data}`),
                response_format: "b64_json",
              },
            }
          : { return_base64: true }),
      }),
    };
  },
};
