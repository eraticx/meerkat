import { canvasImageUrl } from "@meerkat/local-client";
import type { CanvasReference, VideoAsset } from "@meerkat/protocol";
import { ImageIcon } from "lucide-react";
import { createPortal } from "react-dom";

/** @ 补全候选项，区分已连入输入图与画布其他图片节点。 */
export interface PromptMentionOption {
  readonly key: string;
  readonly referenceId: string | null;
  readonly source: CanvasReference["source"];
  readonly title: string;
  readonly image: VideoAsset | undefined;
  readonly connected: boolean;
}

/** @ 补全浮层的定位与当前查询范围。 */
export interface PromptMentionMenuState {
  readonly range: Range;
  readonly query: string;
  readonly left: number;
  readonly top: number;
  readonly placement: "above" | "below";
}

/** 渲染输入 @ 时的轻量候选浮层，优先展示已连入输入图，其次展示可自动连线的画布图片。 */
export function CanvasPromptMentionMenu({
  projectId,
  menu,
  portalTarget,
  options,
  highlightedIndex,
  onHighlight,
  onSelect,
}: {
  readonly projectId: string;
  readonly menu: PromptMentionMenuState;
  readonly portalTarget: HTMLElement;
  readonly options: readonly PromptMentionOption[];
  readonly highlightedIndex: number;
  readonly onHighlight: (index: number) => void;
  readonly onSelect: (option: PromptMentionOption) => void;
}) {
  const connectedOptions = options.filter((option) => option.connected);
  const canvasOptions = options.filter((option) => !option.connected);

  const renderOption = (option: PromptMentionOption) => {
    const index = options.indexOf(option);
    const active = index === highlightedIndex;
    return (
      <button
        key={option.key}
        type="button"
        role="option"
        aria-selected={active}
        className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
          active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
        }`}
        onMouseEnter={() => onHighlight(index)}
        onClick={() => onSelect(option)}
      >
        {option.image ? (
          <img
            src={canvasImageUrl(projectId, option.image.id)}
            alt={option.title}
            loading="lazy"
            className="size-6 shrink-0 rounded object-cover"
          />
        ) : (
          <span className="flex size-6 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground">
            <ImageIcon className="size-3.5" aria-hidden="true" />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate font-medium">{option.title}</span>
        {!option.connected ? (
          <span className="shrink-0 text-[10px] text-muted-foreground">+连线</span>
        ) : null}
      </button>
    );
  };

  return createPortal(
    <div
      role="listbox"
      aria-label="选择引用图片"
      style={{
        left: menu.left,
        top: menu.top,
        transform: menu.placement === "above" ? "translateY(-100%)" : undefined,
      }}
      className="fixed z-50 max-h-56 w-60 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg"
      onMouseDown={(event) => event.preventDefault()}
    >
      {options.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">没有匹配的画布图片</p>
      ) : (
        <>
          {connectedOptions.length > 0 ? (
            <div className="space-y-0.5">
              <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                已连入输入图
              </p>
              {connectedOptions.map(renderOption)}
            </div>
          ) : null}
          {canvasOptions.length > 0 ? (
            <div
              className={
                connectedOptions.length > 0
                  ? "mt-1 space-y-0.5 border-t border-border/60 pt-1"
                  : "space-y-0.5"
              }
            >
              <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                画布图片（自动连线）
              </p>
              {canvasOptions.map(renderOption)}
            </div>
          ) : null}
        </>
      )}
    </div>,
    portalTarget,
  );
}
