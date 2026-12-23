import {
  Children,
  cloneElement,
  isValidElement,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from "react";
import { CircleAlert, Info, Lightbulb, OctagonAlert, TriangleAlert } from "lucide-react";

import { useTranslation } from "@/lib/i18n";

type CalloutKind = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

interface CalloutStyle {
  readonly labelKey: "备注" | "建议" | "重要" | "注意" | "警告";
  readonly icon: ComponentType<{ readonly className?: string; readonly "aria-hidden"?: boolean }>;
  readonly containerClass: string;
  readonly headerClass: string;
}

const CALLOUT_STYLES: Readonly<Record<CalloutKind, CalloutStyle>> = {
  NOTE: {
    labelKey: "备注",
    icon: Info,
    containerClass: "border-info/60 bg-info/[0.06]",
    headerClass: "text-info",
  },
  TIP: {
    labelKey: "建议",
    icon: Lightbulb,
    containerClass: "border-success/60 bg-success/[0.06]",
    headerClass: "text-success",
  },
  IMPORTANT: {
    labelKey: "重要",
    icon: CircleAlert,
    containerClass: "border-chart-4/65 bg-chart-4/[0.07]",
    headerClass: "text-chart-4",
  },
  WARNING: {
    labelKey: "注意",
    icon: TriangleAlert,
    containerClass: "border-warning/65 bg-warning/[0.07]",
    headerClass: "text-warning",
  },
  CAUTION: {
    labelKey: "警告",
    icon: OctagonAlert,
    containerClass: "border-destructive/65 bg-destructive/[0.07]",
    headerClass: "text-destructive",
  },
};

const CALLOUT_MARKER = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\r?\n|[ \t]+|$)/i;

interface ParsedCallout {
  readonly kind: CalloutKind;
  readonly body: ReactNode[];
}

/**
 * 渲染 Markdown 引用块；首段以 GitHub 风格告警标记开头时转为语义化 Callout 卡片。
 * 识别发生在 React 节点层，不放宽 rehype-sanitize 的安全边界。
 */
export function MarkdownBlockquote({
  children,
  paragraphComponent,
}: {
  readonly children?: ReactNode;
  readonly paragraphComponent: unknown;
}) {
  const { t } = useTranslation();
  const callout = parseCallout(children, paragraphComponent);
  if (!callout) {
    return (
      <blockquote className="my-3 border-l-2 border-foreground/20 pl-3.5 text-muted-foreground">
        {children}
      </blockquote>
    );
  }

  const style = CALLOUT_STYLES[callout.kind];
  const Icon = style.icon;
  return (
    <aside
      aria-label={t(style.labelKey)}
      className={`my-3.5 rounded-lg border border-border/50 border-l-[3px] px-3.5 py-2.5 text-foreground ${style.containerClass}`}
    >
      <div
        data-response-quote-excluded
        className={`mb-1.5 flex items-center gap-1.5 text-xs font-semibold tracking-wide select-none ${style.headerClass}`}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden={true} />
        <span>{t(style.labelKey)}</span>
      </div>
      {callout.body.length > 0 ? (
        <div className="min-w-0 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">{callout.body}</div>
      ) : null}
    </aside>
  );
}

/**
 * 从 blockquote 子节点提取首行 `[!NOTE|TIP|IMPORTANT|WARNING|CAUTION]` 标记并剥离伴随换行。
 * 未命中标准告警头时返回 null，交回普通 blockquote 渲染。
 */
function parseCallout(children: ReactNode, paragraphComponent: unknown): ParsedCallout | null {
  const items = Children.toArray(children);
  const firstIndex = items.findIndex((item) => !(typeof item === "string" && !item.trim()));
  if (firstIndex < 0) return null;

  const first = items[firstIndex];
  if (!isParagraphElement(first, paragraphComponent)) return null;

  const paragraphItems = Children.toArray(first.props.children);
  const firstText = paragraphItems[0];
  if (typeof firstText !== "string") return null;

  const match = CALLOUT_MARKER.exec(firstText);
  const rawKind = match?.[1]?.toUpperCase();
  if (!match || !isCalloutKind(rawKind)) return null;

  const remainder = firstText.slice(match[0].length);
  const nextParagraphItems = stripLeadingBreak(
    remainder ? [remainder, ...paragraphItems.slice(1)] : paragraphItems.slice(1),
  );
  const trailingItems = items.slice(firstIndex + 1);
  const body =
    nextParagraphItems.length > 0
      ? [cloneElement(first, undefined, ...nextParagraphItems), ...trailingItems]
      : trailingItems;

  return { kind: rawKind, body };
}

function stripLeadingBreak(nodes: readonly ReactNode[]): ReactNode[] {
  const [first, ...rest] = nodes;
  if (isValidElement(first) && first.type === "br") {
    const [afterBreak, ...remaining] = rest;
    if (typeof afterBreak === "string") {
      const trimmed = afterBreak.replace(/^\r?\n/, "");
      return (trimmed ? [trimmed, ...remaining] : remaining).filter(
        (node) => !(typeof node === "string" && node.length === 0),
      );
    }
    return rest.filter((node) => !(typeof node === "string" && node.length === 0));
  }
  return nodes.filter((node) => !(typeof node === "string" && node.length === 0));
}

function isParagraphElement(
  node: ReactNode,
  paragraphComponent: unknown,
): node is ReactElement<{ readonly children?: ReactNode }> {
  return isValidElement(node) && (node.type === "p" || node.type === paragraphComponent);
}

function isCalloutKind(value: string | undefined): value is CalloutKind {
  return (
    value === "NOTE" ||
    value === "TIP" ||
    value === "IMPORTANT" ||
    value === "WARNING" ||
    value === "CAUTION"
  );
}
