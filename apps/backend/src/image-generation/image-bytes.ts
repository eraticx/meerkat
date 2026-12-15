import { crc32 } from "node:zlib";
import type { ImageContent } from "@earendil-works/pi-ai";
import { imageMediaTypeSchema } from "@meerkat/protocol";

/** 固定校验原因可安全记录；不携带图片内容、供应商响应或本地路径。 */
export class ImageOutputValidationError extends Error {
  public constructor(public readonly reason: "FORMAT" | "ENCODING" | "CONTAINER" | "DIMENSIONS") {
    super(`Image output validation failed: ${reason}`);
    this.name = "ImageOutputValidationError";
  }
}

/**
 * 校验原始图片的编码、容器完整性、容量和像素上限，返回编码中的实际尺寸。
 * 原图保存不依赖预览解码或重编码；完整容器仍不保证所有渲染器均可解码像素。
 */
export function validateImageBytes(
  image: ImageContent,
  maxBytes: number,
): { width: number; height: number } {
  if (!imageMediaTypeSchema.safeParse(image.mimeType).success)
    throw new ImageOutputValidationError("FORMAT");
  if (image.data.length > Math.ceil(maxBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data))
    throw new ImageOutputValidationError("ENCODING");
  const bytes = Buffer.from(image.data, "base64");
  if (!bytes.length || bytes.length > maxBytes || bytes.toString("base64") !== image.data)
    throw new ImageOutputValidationError("ENCODING");
  if (!hasCompleteContainer(bytes, image.mimeType))
    throw new ImageOutputValidationError("CONTAINER");
  const dimensions = readImageDimensions(bytes, image.mimeType);
  if (
    !dimensions ||
    dimensions.width < 1 ||
    dimensions.height < 1 ||
    dimensions.width * dimensions.height > 80_000_000
  )
    throw new ImageOutputValidationError("DIMENSIONS");
  return dimensions;
}

/** 检查格式签名、分块边界和终止标记；PNG 同时核对各块 CRC，拒绝截断或损坏的数据。 */
function hasCompleteContainer(bytes: Buffer, mediaType: string): boolean {
  if (mediaType === "image/png") {
    if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return false;
    let offset = 8;
    let hasPixels = false;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset);
      const end = offset + 12 + length;
      if (end > bytes.length) return false;
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      if (offset === 8 && (type !== "IHDR" || length !== 13)) return false;
      if (crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return false;
      if (type === "IDAT" && length > 0) hasPixels = true;
      if (type === "IEND") return length === 0 && end === bytes.length && hasPixels;
      offset = end;
    }
    return false;
  }
  if (mediaType === "image/jpeg")
    return (
      bytes.length >= 4 &&
      bytes.readUInt16BE(0) === 0xffd8 &&
      bytes.readUInt16BE(bytes.length - 2) === 0xffd9
    );
  if (mediaType === "image/gif") return hasCompleteGif(bytes);
  if (mediaType === "image/webp") {
    if (
      bytes.length < 26 ||
      bytes.toString("ascii", 0, 4) !== "RIFF" ||
      bytes.toString("ascii", 8, 12) !== "WEBP" ||
      bytes.readUInt32LE(4) + 8 !== bytes.length
    )
      return false;
    let offset = 12;
    let hasPixels = false;
    while (offset + 8 <= bytes.length) {
      const length = bytes.readUInt32LE(offset + 4);
      const end = offset + 8 + length + (length % 2);
      if (end > bytes.length) return false;
      const type = bytes.toString("ascii", offset, offset + 4);
      if ((type === "VP8 " || type === "VP8L" || type === "ANMF") && length > 0) hasPixels = true;
      offset = end;
    }
    return offset === bytes.length && hasPixels;
  }
  return false;
}

/** 遍历 GIF 色表、图像与扩展子块，要求至少一帧并以完整 trailer 结束。 */
function hasCompleteGif(bytes: Buffer): boolean {
  if (bytes.length < 13 || !/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return false;
  const tableBytes = (flags: number) => (flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0);
  let offset = 13 + tableBytes(bytes.readUInt8(10));
  let hasPixels = false;
  while (offset < bytes.length) {
    const kind = bytes[offset++];
    if (kind === 0x3b) return offset === bytes.length && hasPixels;
    if (kind === 0x2c) {
      if (offset + 9 > bytes.length) return false;
      offset += 9 + tableBytes(bytes.readUInt8(offset + 8));
      if (offset >= bytes.length) return false;
      const codeSize = bytes.readUInt8(offset++);
      if (codeSize < 2 || codeSize > 8) return false;
    } else if (kind === 0x21) {
      if (offset >= bytes.length) return false;
      offset++;
    } else return false;
    let hasData = false;
    let terminated = false;
    while (offset < bytes.length) {
      const length = bytes.readUInt8(offset++);
      if (length === 0) {
        terminated = true;
        break;
      }
      if (offset + length > bytes.length) return false;
      hasData = true;
      offset += length;
    }
    if (!terminated || (kind === 0x2c && !hasData)) return false;
    if (kind === 0x2c) hasPixels = true;
  }
  return false;
}

/** 仅解析图片容器头部以获取像素宽高，不触发完整像素解码。 */
export function readImageDimensions(
  bytes: Buffer,
  mediaType: string,
): { width: number; height: number } | null {
  if (
    mediaType === "image/png" &&
    bytes.length >= 33 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString("ascii", 12, 16) === "IHDR"
  )
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (
    mediaType === "image/gif" &&
    bytes.length >= 13 &&
    /^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))
  )
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  if (mediaType === "image/jpeg" && bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) return null;
      if (marker === 0x01 || (marker !== undefined && marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) return null;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) return null;
      if (
        marker !== undefined &&
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker,
        ) &&
        length >= 8
      )
        return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
      offset += length;
    }
  }
  if (
    mediaType === "image/webp" &&
    bytes.length >= 25 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    const kind = bytes.toString("ascii", 12, 16);
    if (kind === "VP8X" && bytes.length >= 30)
      return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
    if (
      kind === "VP8 " &&
      bytes.length >= 30 &&
      bytes.subarray(23, 26).equals(Buffer.from([0x9d, 0x01, 0x2a]))
    )
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    if (kind === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
  }
  return null;
}
