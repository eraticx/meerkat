import { Buffer } from "node:buffer";
import type { ImageContent } from "@earendil-works/pi-ai";
import { ImageProviderError, type ValidatedImageInput } from "./image-provider-types.js";

/** 按原始字节识别格式，不解码像素或重编码；不支持的格式抛出 INVALID_IMAGE。 */
export function imageMediaType(bytes: Buffer): ImageContent["mimeType"] {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP")
    return "image/webp";
  throw new ImageProviderError("INVALID_IMAGE");
}

/** 校验来源图片数量、Base64 编码、字节容量及 MIME；失败时不构造网络请求。 */
export function validateImageInputs(
  images: readonly ImageContent[],
  maxBytes: number,
): ValidatedImageInput[] {
  if (images.length > 16)
    throw new ImageProviderError("INVALID_REQUEST", "单次请求最多支持 16 张输入图片。");
  return images.map((image) => {
    if (
      image.data.length > Math.ceil(maxBytes / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
    )
      throw new ImageProviderError("INVALID_IMAGE");
    const bytes = Buffer.from(image.data, "base64");
    if (
      !bytes.length ||
      bytes.length > maxBytes ||
      bytes.toString("base64") !== image.data ||
      imageMediaType(bytes) !== image.mimeType
    )
      throw new ImageProviderError("INVALID_IMAGE");
    return { image, bytes };
  });
}

/** 以已验证的原图构造 Edits 文件上传；边界由 Fetch 设置，禁止载荷覆盖来源。 */
export function createImageMultipart(
  payload: Record<string, unknown>,
  images: readonly ValidatedImageInput[],
): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(payload)) {
    if (key === "image" || key === "image[]") throw new ImageProviderError("INVALID_REQUEST");
    if (value !== undefined && value !== null)
      form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  const extensions: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
  };
  for (const [index, { image, bytes }] of images.entries()) {
    form.append(
      images.length === 1 ? "image" : "image[]",
      new Blob([new Uint8Array(bytes)], { type: image.mimeType }),
      `reference-${index + 1}.${extensions[image.mimeType] ?? "png"}`,
    );
  }
  return form;
}
