import { useState } from "react";
import { attachmentIdFromText, imageResultSchema, type PiAgentMessage } from "@meerkat/protocol";

import { attachmentContentUrl } from "@/lib/api/attachments";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useSessionStore } from "@/features/session/state/session-store";
import { ImagePreviewDialog } from "./image-preview-dialog";

type UserContent = Extract<PiAgentMessage, { role: "user" }>["content"];

const COMPACT_PREVIEW_WIDTH = 256;
const DEFAULT_PREVIEW_WIDTH = 768;

/** 加载托管图片；列表默认请求缩略图降低解码内存，点击放大预览时仍展示完整原图。 */
export function StoredImage({
  id,
  compact = false,
  alt = "消息图片",
  className,
  previewable = false,
  previewWidth,
  loading = "lazy",
  pending = false,
  onLoad,
  onError,
}: {
  readonly id: string;
  readonly compact?: boolean;
  readonly alt?: string;
  readonly className?: string;
  readonly previewable?: boolean;
  /** 列表展示时的预览宽度上限；默认按紧凑或常规尺寸选择固定档位以复用 HTTP 缓存。 */
  readonly previewWidth?: number;
  readonly loading?: "eager" | "lazy";
  readonly pending?: boolean;
  readonly onLoad?: () => void;
  readonly onError?: () => void;
}) {
  const sessionId = useSessionStore((state) => state.selectedSessionId);
  const [failed, setFailed] = useState(false);
  const [usePending, setUsePending] = useState(pending);
  const effectiveSessionId = usePending ? null : sessionId;
  const displayWidth = previewWidth ?? (compact ? COMPACT_PREVIEW_WIDTH : DEFAULT_PREVIEW_WIDTH);
  return failed ? (
    <span className="text-xs text-destructive">图片文件不可用</span>
  ) : (
    <MessageImage
      src={attachmentContentUrl(id, effectiveSessionId, displayWidth)}
      previewSrc={attachmentContentUrl(id, effectiveSessionId)}
      compact={compact}
      alt={alt}
      className={className}
      previewable={previewable}
      loading={loading}
      onLoad={onLoad}
      onError={() => {
        if (pending && sessionId && usePending) {
          setUsePending(false);
          return;
        }
        setFailed(true);
        onError?.();
      }}
    />
  );
}

/** 统一消息图片的缩略图样式，按需提供鼠标与键盘可打开的完整图片预览。 */
function MessageImage({
  src,
  previewSrc,
  compact = false,
  alt = "消息图片",
  className,
  previewable = false,
  loading = "lazy",
  onLoad,
  onError,
}: {
  readonly src: string;
  readonly previewSrc?: string;
  readonly compact?: boolean;
  readonly alt?: string;
  readonly className?: string | undefined;
  readonly previewable?: boolean;
  readonly loading?: "eager" | "lazy";
  readonly onLoad?: (() => void) | undefined;
  readonly onError?: () => void;
}) {
  const [previewed, setPreviewed] = useState(false);
  const image = (
    <img
      loading={loading}
      decoding="async"
      src={src}
      alt={alt}
      onLoad={onLoad}
      onError={onError}
      className={cn(
        compact ? "max-h-24 rounded-md border" : "my-2 max-h-72 rounded-lg border",
        className,
      )}
    />
  );
  if (!previewable) return image;
  return (
    <>
      <button
        type="button"
        title={t("预览图片")}
        aria-label={t("预览图片 {alt}", { alt })}
        onClick={() => setPreviewed(true)}
        className="block max-w-full shrink-0 cursor-zoom-in rounded-lg outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {image}
      </button>
      <ImagePreviewDialog
        image={previewed ? { src: previewSrc ?? src, alt } : null}
        onClose={() => setPreviewed(false)}
      />
    </>
  );
}

/** 按原始顺序展示文字、托管图片和历史内嵌图片，所有用户图片均可单击放大。 */
export function UserContent({
  content,
  pending = false,
}: {
  readonly content: UserContent;
  readonly pending?: boolean;
}) {
  if (typeof content === "string") return content;
  return content.map((block, index) => {
    const id = block.type === "text" ? attachmentIdFromText(block.text) : null;
    if (id) return <StoredImage key={index} id={id} pending={pending} previewable />;
    if (block.type === "text") {
      return block.text ? <span key={index}>{block.text}</span> : null;
    }
    return (
      <MessageImage key={index} src={`data:${block.mimeType};base64,${block.data}`} previewable />
    );
  });
}

/** 展示引用消息或编辑状态中的图片，保留紧凑布局并支持单击放大。 */
export function UserImages({
  content,
  pending = false,
}: {
  readonly content: UserContent;
  readonly pending?: boolean;
}) {
  if (typeof content === "string") return null;
  return (
    <div className="flex gap-2 overflow-x-auto px-1">
      {content.map((block, index) => {
        const id = block.type === "text" ? attachmentIdFromText(block.text) : null;
        if (id) return <StoredImage key={index} id={id} pending={pending} compact previewable />;
        return block.type === "image" ? (
          <MessageImage
            key={index}
            src={`data:${block.mimeType};base64,${block.data}`}
            compact
            previewable
          />
        ) : null;
      })}
    </div>
  );
}

/** Returns editable prose without exposing internal attachment markers. */
export function userMessageText(content: UserContent): string {
  return typeof content === "string"
    ? content
    : content
        .flatMap((block) =>
          block.type === "text" && !attachmentIdFromText(block.text) ? [block.text] : [],
        )
        .join("");
}

/** 统计用户消息中包含的托管图片占位符与历史内嵌图片数量。 */
export function userMessageImageCount(content: UserContent): number {
  if (typeof content === "string") return 0;
  let count = 0;
  for (const block of content) {
    if (block.type === "image" || (block.type === "text" && attachmentIdFromText(block.text))) {
      count += 1;
    }
  }
  return count;
}

/** 判断用户消息是否包含至少一张图片（托管占位或历史内嵌图片）。 */
export function userMessageHasImages(content: UserContent): boolean {
  return userMessageImageCount(content) > 0;
}

/** Extracts image references from tool content and sanitized tool details. */
export function collectImageIds(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return [...new Set(value.flatMap(collectImageIds))];
  const record = value as Record<string, unknown>;
  const generated = imageResultSchema.safeParse(record["details"] ?? value);
  if (generated.success)
    return [
      ...new Set(
        generated.data.items.flatMap((item) =>
          item.images.map((image) => image.canonical.attachmentId),
        ),
      ),
    ];
  if (record["type"] === "attachment" && typeof record["attachmentId"] === "string")
    return [record["attachmentId"]];
  if (record["type"] === "text" && typeof record["text"] === "string") {
    const id = attachmentIdFromText(record["text"]);
    return id ? [id] : [];
  }
  return [...new Set(Object.values(record).flatMap(collectImageIds))];
}
