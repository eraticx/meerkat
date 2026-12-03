import { attachmentIdFromText } from "@meerkat/protocol";
import {
  StoredImage,
  collectImageIds,
} from "@/features/image-generation/components/message-images";
import { useState } from "react";
import {
  BookOpen,
  FilePenLine,
  FileText,
  FolderOpen,
  Globe,
  LoaderCircle,
  Search,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import { t } from "@/lib/i18n";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import type { SessionToolView } from "@/features/session/state/session-store";
import type { ToolRunItem } from "./conversation-render-items";
import { presentTool, presentToolGroup } from "./tool-presentation";
import { ToolDuration } from "./tool-duration";

interface CollapsibleToolViewProps {
  readonly tool: SessionToolView;
  readonly defaultOpen?: boolean;
  readonly active?: boolean;
  readonly expanded?: boolean | undefined;
  readonly onExpandedChange?: (expanded: boolean) => void;
}

const ICONS: Readonly<Record<ReturnType<typeof presentTool>["icon"], LucideIcon>> = {
  file: FileText,
  edit: FilePenLine,
  search: Search,
  folder: FolderOpen,
  terminal: SquareTerminal,
  web: Globe,
  tool: Wrench,
};

/** Reads only Pi text content; structured details never enter the result panel. */
function getResultContent(value: unknown): string {
  if (!value || typeof value !== "object" || !("content" in value)) return "";
  const blocks = value.content;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .flatMap((block: unknown) => {
      if (!block || typeof block !== "object" || !("type" in block) || block.type !== "text")
        return [];
      if (!("text" in block) || typeof block.text !== "string") return [];
      return attachmentIdFromText(block.text) ? [] : [block.text];
    })
    .join("\n");
}

/** 连续工具与思考按原顺序组成可展开 Trace，展开选择由调用方按工具身份保存。 */
export function ToolExecutionGroup({
  items,
  active = false,
  expanded,
  onExpandedChange,
  detailExpanded,
  onDetailExpandedChange,
}: {
  readonly items: readonly ToolRunItem[];
  readonly active?: boolean;
  readonly expanded?: boolean;
  readonly onExpandedChange?: (expanded: boolean) => void;
  readonly detailExpanded?: (toolKey: string) => boolean | undefined;
  readonly onDetailExpandedChange?: (toolKey: string, expanded: boolean) => void;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const isOpen = expanded ?? localOpen;
  const onlyItem = items[0];
  if (items.length === 1 && onlyItem?.kind === "tool") {
    return (
      <CollapsibleToolView
        tool={onlyItem.tool}
        active={active}
        expanded={detailExpanded?.(onlyItem.tool.key)}
        onExpandedChange={(next) => {
          onDetailExpandedChange?.(onlyItem.tool.key, next);
          onExpandedChange?.(next);
        }}
      />
    );
  }
  const tools = items.flatMap((item) => (item.kind === "tool" ? [item.tool] : []));
  const summary = presentToolGroup(tools, active);
  const waitingTool = active ? tools.findLast((tool) => tool.status === "running") : undefined;
  const isRunning =
    active &&
    tools.some(
      (tool) =>
        tool.status === "running" || tool.status === "pending" || tool.status === "preparing",
    );
  const status = isRunning ? "running" : tools.some((tool) => tool.isError) ? "error" : undefined;

  return (
    <Trace className="mb-2 gap-1" data-response-quote-excluded>
      <TraceCollapsible
        open={isOpen}
        onOpenChange={(next) => (onExpandedChange ? onExpandedChange(next) : setLocalOpen(next))}
      >
        <TraceCollapsibleTrigger
          className="w-full px-1.5 py-1 hover:bg-muted/45"
          title={summary.label + " · " + summary.count}
        >
          <TraceLine status={status} className="w-full text-xs">
            <TraceIcon>
              <BookOpen className="size-3.5" />
            </TraceIcon>
            <TraceTitle className="flex-1 font-medium">{summary.label}</TraceTitle>
            <TraceDescription>{summary.count}</TraceDescription>
            {!isOpen && waitingTool ? (
              <ToolDuration key={waitingTool.key} tool={waitingTool} active={active} />
            ) : null}
            {isRunning ? (
              <TraceIcon>
                <LoaderCircle className="size-3.5 animate-spin" />
              </TraceIcon>
            ) : null}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="mt-1 max-h-80 space-y-0.5 overflow-y-auto overscroll-contain pl-3">
          {items.map((item, index) =>
            item.kind === "tool" ? (
              <CollapsibleToolView
                key={item.tool.key}
                tool={item.tool}
                active={active}
                expanded={detailExpanded?.(item.tool.key)}
                onExpandedChange={(next) => onDetailExpandedChange?.(item.tool.key, next)}
              />
            ) : (
              <ThinkingSummary
                key={item.id}
                text={item.text}
                active={active && index === items.length - 1}
                className="px-1.5 py-1"
              />
            ),
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

/** 流式思考自动展开；用户主动选择优先，长内容在明细内部滚动。 */
export function ThinkingSummary({
  text,
  active = false,
  className = "text-xs text-muted-foreground",
}: {
  readonly text: string;
  readonly active?: boolean;
  readonly className?: string;
}) {
  const [open, setOpen] = useState<boolean>();
  return (
    <Trace data-response-quote-excluded className={className}>
      <TraceCollapsible open={open ?? active} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger className="py-0.5">
          <TraceLine status={active ? "running" : undefined} className="text-xs">
            <TraceIcon>
              {active ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <BookOpen className="size-3.5" />
              )}
            </TraceIcon>
            <TraceTitle className="font-medium">{t("思考摘要")}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="max-h-72 overflow-y-auto overscroll-contain text-xs leading-5 whitespace-pre-wrap break-words select-text">
          <div data-locale-skip>{text}</div>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

/**
 * 用 Trace 展示真实调用状态、耗时和输出；结构化传输信息不进入明细。
 * Codemode 有子调用时保留子记录，只有明确失败时才同时显示脚本输出。
 */
export function CollapsibleToolView({
  tool,
  defaultOpen = false,
  active = false,
  expanded,
  onExpandedChange,
}: CollapsibleToolViewProps) {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const isOpen = expanded ?? localOpen;
  const isRunning =
    active &&
    (tool.status === "running" || tool.status === "pending" || tool.status === "preparing");
  const status = tool.isError ? "error" : isRunning ? "running" : undefined;
  const presentation = presentTool(tool, active);
  const Icon = ICONS[presentation.icon];
  const result = tool.status === "completed" ? tool.result : (tool.partialResult ?? tool.result);
  const hideScriptOutput =
    tool.toolName.toLowerCase() === "codemode" &&
    Boolean(tool.children?.length) &&
    tool.isError !== true;
  const output = hideScriptOutput ? "" : getResultContent(result);
  const imageIds = tool.hideImages || hideScriptOutput ? [] : collectImageIds(result);

  return (
    <Trace className="my-1 gap-1" data-response-quote-excluded>
      <TraceCollapsible
        open={isOpen}
        onOpenChange={(next) => (onExpandedChange ? onExpandedChange(next) : setLocalOpen(next))}
      >
        <TraceCollapsibleTrigger className="w-full px-1.5 py-1.5 hover:bg-muted/45">
          <TraceLine status={status} className="w-full text-xs">
            <TraceIcon>
              <Icon className="size-3.5" />
            </TraceIcon>
            <span className="shrink-0 font-medium">{presentation.label}</span>
            {presentation.target ? (
              <TraceTitle
                className="flex-1 font-mono"
                title={
                  presentation.scope
                    ? `${presentation.target} (${presentation.scope})`
                    : presentation.target
                }
                data-locale-skip
              >
                {presentation.target}
              </TraceTitle>
            ) : (
              <TraceTitle className="flex-1" />
            )}
            {presentation.scope ? (
              <span
                className="max-w-[40%] min-w-0 shrink truncate font-mono text-[11px] text-muted-foreground/80"
                title={presentation.scope}
                data-locale-skip
              >
                {presentation.scope}
              </span>
            ) : null}
            <ToolDuration tool={tool} active={active} />
            {isRunning ? (
              <TraceIcon>
                <LoaderCircle className="size-3.5 animate-spin" />
              </TraceIcon>
            ) : null}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="mt-1 pl-3 text-xs">
          {output || imageIds.length ? (
            <div
              className="overflow-hidden rounded-lg border border-border/70 bg-muted/15"
              data-locale-skip
            >
              {imageIds.length ? (
                <div className="px-3 pt-2">
                  {imageIds.map((id) => (
                    <StoredImage key={id} id={id} />
                  ))}
                </div>
              ) : null}
              {output ? (
                <pre
                  className={
                    "max-h-72 overflow-auto px-3 py-2 font-mono text-[11px] leading-5 whitespace-pre-wrap break-words text-foreground overscroll-contain " +
                    (imageIds.length ? "border-t border-border/50" : "")
                  }
                >
                  {output}
                </pre>
              ) : null}
            </div>
          ) : isRunning || tool.children?.length ? null : (
            <div className="px-1.5 text-[11px] text-muted-foreground">{t("（无输出）")}</div>
          )}
          {tool.children?.length ? (
            <div className="mt-1">
              {tool.children.map((child) => (
                <CollapsibleToolView
                  key={child.key}
                  tool={child}
                  active={active && tool.status !== "completed"}
                />
              ))}
            </div>
          ) : null}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
