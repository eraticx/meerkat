import type { PhotonImage } from "@silvia-odwyer/photon-node";

import { readImageDimensions } from "../image-generation/image-bytes.js";
import type { LoadedAttachment } from "./service.js";

/** 同时进入 Photon WASM 解码缩放的并发上限，防止多张大图并发解码造成内存尖峰。 */
const MAX_CONCURRENT_RESIZES = 2;
const PREVIEW_JPEG_QUALITY = 82;

export interface RenderedAttachmentContent {
  readonly content: Buffer;
  readonly mediaType: string;
}

const inFlight = new Map<string, Promise<RenderedAttachmentContent>>();
const queue: Array<() => void> = [];
let activeResizes = 0;

function acquireResizeSlot(): Promise<void> {
  if (activeResizes < MAX_CONCURRENT_RESIZES) {
    activeResizes += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    queue.push(() => {
      activeResizes += 1;
      resolve();
    });
  });
}

function releaseResizeSlot(): void {
  activeResizes = Math.max(0, activeResizes - 1);
  const next = queue.shift();
  if (next) next();
}

/**
 * 为列表展示按需生成等比缩放预览图；GIF、原图不宽于目标宽度或缩放失败时回退原图。
 * 同一附件与目标宽度的并发请求共用一次缩放任务，避免重复占用 WASM 内存。
 *
 * @param attachment - 已读取的原始附件内容。
 * @param maxWidth - 目标最大宽度（像素）。
 * @returns 预览图字节与媒体类型。
 */
export function renderAttachmentPreview(
  attachment: LoadedAttachment,
  maxWidth: number,
): Promise<RenderedAttachmentContent> {
  if (attachment.mediaType === "image/gif") {
    return Promise.resolve({ content: attachment.data, mediaType: attachment.mediaType });
  }
  const dimensions = readImageDimensions(attachment.data, attachment.mediaType);
  if (
    !dimensions ||
    dimensions.width <= maxWidth ||
    dimensions.width < 1 ||
    dimensions.height < 1
  ) {
    return Promise.resolve({ content: attachment.data, mediaType: attachment.mediaType });
  }
  const key = `${attachment.id}:${attachment.size}:${maxWidth}`;
  const existing = inFlight.get(key);
  if (existing) return existing;

  const task = resizeAttachment(attachment, dimensions, maxWidth).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, task);
  return task;
}

async function resizeAttachment(
  attachment: LoadedAttachment,
  dimensions: { readonly width: number; readonly height: number },
  maxWidth: number,
): Promise<RenderedAttachmentContent> {
  await acquireResizeSlot();
  let original: PhotonImage | undefined;
  let scaled: PhotonImage | undefined;
  try {
    const targetWidth = maxWidth;
    const targetHeight = Math.max(
      1,
      Math.round((dimensions.height * targetWidth) / dimensions.width),
    );
    const photon = await import("@silvia-odwyer/photon-node");
    original = photon.PhotonImage.new_from_byteslice(attachment.data);
    scaled = photon.resize(original, targetWidth, targetHeight, photon.SamplingFilter.CatmullRom);
    if (attachment.mediaType === "image/jpeg") {
      return {
        content: Buffer.from(scaled.get_bytes_jpeg(PREVIEW_JPEG_QUALITY)),
        mediaType: "image/jpeg",
      };
    }
    return {
      content: Buffer.from(scaled.get_bytes_webp()),
      mediaType: "image/webp",
    };
  } catch {
    return { content: attachment.data, mediaType: attachment.mediaType };
  } finally {
    scaled?.free();
    original?.free();
    releaseResizeSlot();
  }
}
