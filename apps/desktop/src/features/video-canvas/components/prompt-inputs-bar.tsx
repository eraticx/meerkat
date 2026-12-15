import { canvasImageUrl } from "@meerkat/local-client";
import type { CanvasReference, VideoAsset } from "@meerkat/protocol";
import { ImageIcon, X } from "lucide-react";

/** 输入图胶囊条目，展示已挂载的显式引用与缩略图。 */
export interface PromptInputItem {
  readonly referenceId: string;
  readonly source: CanvasReference["source"];
  readonly title: string;
  readonly image: VideoAsset | undefined;
  readonly locked: boolean;
}

/** 在提示词输入区上方就地展示当前输入图胶囊，支持点击插入引用或一键移除。 */
export function CanvasPromptInputsBar({
  projectId,
  items,
  disabled,
  maxInputImages,
  onMention,
  onRemove,
}: {
  readonly projectId: string;
  readonly items: readonly PromptInputItem[];
  readonly disabled: boolean;
  readonly maxInputImages: number | null;
  readonly onMention: (item: PromptInputItem) => void;
  readonly onRemove: (referenceId: string) => void;
}) {
  if (items.length === 0) return null;
  const exceedsLimit = maxInputImages !== null && items.length > maxInputImages;
  return (
    <div
      aria-label="已选输入图"
      className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-2.5 py-2"
    >
      {items.map((item) => (
        <div
          key={item.referenceId}
          className="inline-flex max-w-44 items-center gap-1 rounded-lg border border-border/70 bg-background/90 p-0.5 pr-1 text-xs shadow-2xs"
        >
          <button
            type="button"
            disabled={disabled}
            title={`在光标处插入 @${item.title}`}
            className="inline-flex min-w-0 items-center gap-1.5 rounded-md pr-0.5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-muted/70 disabled:opacity-60"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onMention(item)}
          >
            {item.image ? (
              <img
                src={canvasImageUrl(projectId, item.image.id)}
                alt={item.title}
                loading="lazy"
                className="size-6 shrink-0 rounded-md object-cover"
              />
            ) : (
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <ImageIcon className="size-3.5" aria-hidden="true" />
              </span>
            )}
            <span className="truncate font-medium">{item.title}</span>
          </button>
          <button
            type="button"
            disabled={disabled || item.locked}
            aria-label={`移除输入图 ${item.title}`}
            title="移除输入图"
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors enabled:cursor-pointer enabled:hover:bg-muted enabled:hover:text-foreground disabled:opacity-40"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onRemove(item.referenceId)}
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </div>
      ))}
      {maxInputImages !== null && items.length > 1 ? (
        <span
          className={`ml-auto text-[11px] ${
            exceedsLimit ? "font-medium text-amber-600" : "text-muted-foreground"
          }`}
        >
          {items.length}/{maxInputImages} 张
        </span>
      ) : null}
    </div>
  );
}
