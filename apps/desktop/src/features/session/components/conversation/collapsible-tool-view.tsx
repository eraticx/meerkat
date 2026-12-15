import { attachmentIdFromText } from "@meerkat/protocol";
import {
  StoredImage,
  collectImageIds,
} from "@/features/image-generation/components/message-images";
import { useState, type ComponentProps } from "react";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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

type ToolExecutionRow =
  | { readonly kind: "tool"; readonly tool: SessionToolView; readonly active: boolean }
  | Extract<ToolRunItem, { kind: "thinking" }>;

/** 按原顺序投影同级工具行，脚本有子调用时只在失败后保留自身结果入口。 */
function appendToolRows(rows: ToolExecutionRow[], tool: SessionToolView, active: boolean): void {
  const children = tool.children ?? [];
  if (!children.length || tool.toolName.toLowerCase() !== "codemode" || tool.isError === true) {
    rows.push({ kind: "tool", tool, active });
  }
  for (const child of children) {
    appendToolRows(rows, child, active && tool.status !== "completed");
  }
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

/** 在同一个折叠按钮上提供命令原文预览，让长命令可滚动查看。 */
function ToolRowTrigger({
  command,
  children,
  ...props
}: ComponentProps<typeof TraceCollapsibleTrigger> & { readonly command: string | null }) {
  if (!command) return <TraceCollapsibleTrigger {...props}>{children}</TraceCollapsibleTrigger>;

  return (
    <Tooltip>
      <TooltipTrigger delay={300} render={<TraceCollapsibleTrigger {...props} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent
        align="start"
        className="max-w-[min(36rem,var(--available-width))]"
        data-locale-skip
        data-response-quote-excluded
      >
        <pre className="max-h-[min(16rem,calc(var(--available-height)-0.75rem))] min-w-0 overflow-auto overscroll-contain whitespace-pre-wrap wrap-anywhere select-text">
          {command}
        </pre>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * 展示连续工具与思考的可展开摘要，脚本子调用与直接调用同级。
 * @param props 原始分组及运行状态。摘要和调用明细的展开选择由调用方分别保存。
 * @returns 单个独立工具行，或包含同级工具行和思考摘要的 Trace。
 */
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
  if (items.length === 1 && onlyItem?.kind === "tool" && !onlyItem.tool.children?.length) {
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
  const tools: SessionToolView[] = [];
  const rows: ToolExecutionRow[] = [];
  for (const item of items) {
    if (item.kind === "thinking") rows.push(item);
    else {
      tools.push(item.tool);
      appendToolRows(rows, item.tool, active);
    }
  }
  const visibleTools = rows.flatMap((row) => (row.kind === "tool" ? [row.tool] : []));
  const summary = presentToolGroup(tools, visibleTools, active, isOpen);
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
        <ToolRowTrigger
          className="w-full px-1.5 py-1 hover:bg-muted/45"
          command={summary.commandStatus ? summary.label : null}
          title={summary.commandStatus ? undefined : `${summary.label} · ${summary.count}`}
        >
          <TraceLine status={status} className="w-full text-xs">
            <TraceIcon>
              <BookOpen className="size-3.5" />
            </TraceIcon>
            {summary.commandStatus ? (
              <span className="sr-only">{summary.commandStatus}</span>
            ) : null}
            <TraceTitle
              className={summary.commandStatus ? "flex-1 font-mono" : "flex-1 font-medium"}
              data-locale-skip={summary.commandStatus ? true : undefined}
            >
              {summary.label}
            </TraceTitle>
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
        </ToolRowTrigger>
        <TraceCollapsibleContent className="mt-1 max-h-80 space-y-0.5 overflow-y-auto overscroll-contain pl-3">
          {rows.map((row, index) =>
            row.kind === "tool" ? (
              <CollapsibleToolView
                key={row.tool.key}
                tool={row.tool}
                active={row.active}
                expanded={detailExpanded?.(row.tool.key)}
                onExpandedChange={(next) => onDetailExpandedChange?.(row.tool.key, next)}
              />
            ) : (
              <ThinkingSummary
                key={row.id}
                text={row.text}
                active={active && index === rows.length - 1}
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
 * 展示一条工具调用，命令标题单行省略，悬停查看原文。
 * @param props 工具视图、活动状态与按调用身份保存的明细展开选择。
 * @returns 展示工具标题、状态及可展开结果的 Trace 工具行。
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
  const command = presentation.command;
  const Icon = ICONS[presentation.icon];
  const result = tool.status === "completed" ? tool.result : (tool.partialResult ?? tool.result);
  // 收起态不展示结果面板，避免每次渲染拼接大段输出并递归扫描图片引用。
  const output = isOpen ? getResultContent(result) : "";
  const imageIds = isOpen && !tool.hideImages ? collectImageIds(result) : [];

  return (
    <Trace className="my-1 gap-1" data-response-quote-excluded>
      <TraceCollapsible
        open={isOpen}
        onOpenChange={(next) => (onExpandedChange ? onExpandedChange(next) : setLocalOpen(next))}
      >
        <ToolRowTrigger className="w-full px-1.5 py-1.5 hover:bg-muted/45" command={command}>
          <TraceLine status={status} className="w-full text-xs">
            <TraceIcon>
              <Icon className="size-3.5" />
            </TraceIcon>
            <span className={command ? "sr-only" : "shrink-0 font-medium"}>
              {presentation.label}
            </span>
            {command ? (
              <TraceTitle className="flex-1 font-mono" data-locale-skip>
                {command}
              </TraceTitle>
            ) : presentation.target ? (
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
        </ToolRowTrigger>
        <TraceCollapsibleContent className="mt-1 pl-3 text-xs">
          {output || imageIds.length ? (
            <div
              className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/70 bg-muted/15"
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
                <pre className="max-h-72 overflow-auto px-3 py-2 font-mono text-[11px] leading-5 whitespace-pre-wrap break-words text-foreground overscroll-contain">
                  {output}
                </pre>
              ) : null}
            </div>
          ) : isRunning || command ? null : (
            <div className="px-1.5 text-[11px] text-muted-foreground">{t("（无输出）")}</div>
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
