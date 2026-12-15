import { Buffer } from "node:buffer";

import type { VideoFirstFrameLimits } from "./video-provider-types.js";
import { VideoProviderError } from "./video-transport.js";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** 校验 PNG 签名、大小和尺寸，返回图片宽高。 */
export function readVideoFirstFrameSize(
  frame: Uint8Array,
  limits: VideoFirstFrameLimits,
): { width: number; height: number } {
  const bytes = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
  if (
    bytes.length < 33 ||
    bytes.length > limits.maxBytes ||
    !bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  )
    throw new VideoProviderError("INVALID_REQUEST");
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if ([width, height].some((size) => size < limits.minDimension || size > limits.maxDimension))
    throw new VideoProviderError("INVALID_REQUEST");
  const bounds = limits.aspectRatio;
  if (bounds && (width / height < bounds.min || width / height > bounds.max))
    throw new VideoProviderError("INVALID_REQUEST");
  return { width, height };
}

/** 校验 PNG 签名、大小和尺寸，返回保留原字节的 Data URI 及图片宽高。 */
export function encodeVideoFirstFrame(
  frame: Uint8Array,
  limits: VideoFirstFrameLimits,
): { dataUrl: string; width: number; height: number } {
  const { width, height } = readVideoFirstFrameSize(frame, limits);
  const bytes = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
  return { dataUrl: `data:${limits.mediaType};base64,${bytes.toString("base64")}`, width, height };
}
