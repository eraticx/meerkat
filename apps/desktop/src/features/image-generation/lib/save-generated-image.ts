import { isTauri, invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { request } from "@meerkat/local-client";
import type { ImageMediaType } from "@meerkat/protocol";
import { attachmentContentPath } from "@/lib/api/attachments";

/** 导出指定会话的原图字节；在打开保存对话框前固定会话，避免切换会话后读取其他副本。 */
export async function saveGeneratedImage(
  id: string,
  mediaType: ImageMediaType,
  sessionId: string,
): Promise<void> {
  const extension = mediaType === "image/jpeg" ? "jpg" : mediaType.slice(6);
  const name = `image-${id.slice(0, 8)}.${extension}`;
  const path = isTauri()
    ? await save({ defaultPath: name, filters: [{ name: "图片", extensions: [extension] }] })
    : null;
  if (isTauri() && !path) return;
  const response = await request(attachmentContentPath(id, sessionId));
  const bytes = await response.arrayBuffer();
  if (path) {
    await invoke("save_generated_image", { path, bytes: Array.from(new Uint8Array(bytes)) });
    return;
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: mediaType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
