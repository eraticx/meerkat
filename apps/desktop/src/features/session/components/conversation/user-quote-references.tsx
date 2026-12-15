import { useState } from "react";
import { normalizeQuotedReference, type QuotedReferenceEntry } from "@meerkat/protocol";
import { ChevronDown, Quote, X } from "lucide-react";

import { t, useLocaleStore } from "@/lib/i18n";

/** 展示已持久化的引用摘录及对应批注；总正文为空时作为独立主体默认展开。 */
export function UserQuoteReferences({
  quotes,
  onRemove,
  disabled = false,
  defaultExpanded = false,
  standalone = false,
}: {
  readonly quotes: readonly QuotedReferenceEntry[];
  readonly onRemove?: (index: number) => void;
  readonly disabled?: boolean;
  readonly defaultExpanded?: boolean;
  readonly standalone?: boolean;
}) {
  useLocaleStore((state) => state.locale);
  const [expanded, setExpanded] = useState(defaultExpanded);
  if (quotes.length === 0) return null;
  const normalized = quotes.map(normalizeQuotedReference);
  const collapsedPreview = (
    normalized.find((item) => item.comment)?.comment ??
    normalized[0]?.text ??
    ""
  )
    .replace(/\s+/g, " ")
    .slice(0, 56);
  return (
    <div
      className={
        standalone ? "min-w-0 text-xs" : "mt-2 min-w-0 border-t border-foreground/10 pt-1.5 text-xs"
      }
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={t(expanded ? "收起引用" : "展开引用")}
        onClick={() => setExpanded((current) => !current)}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Quote className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="shrink-0">{t("引用内容 · {count} 段", { count: normalized.length })}</span>
        {!expanded ? (
          <span className="min-w-0 flex-1 truncate" data-locale-skip>
            {collapsedPreview}
          </span>
        ) : null}
        <ChevronDown
          className={`size-3.5 shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      {expanded ? (
        <div className={`mt-2 space-y-2 overflow-y-auto ${standalone ? "max-h-72" : "max-h-48"}`}>
          {normalized.map(({ text, comment }, index) => (
            <div key={index} className="min-w-0 border-l-2 border-foreground/20 pl-2">
              <div className="flex items-center justify-between gap-2 text-muted-foreground">
                <span>{t("引用 {index}", { index: index + 1 })}</span>
                {onRemove ? (
                  <button
                    type="button"
                    title={t("移除引用 {index}", { index: index + 1 })}
                    aria-label={t("移除引用 {index}", { index: index + 1 })}
                    disabled={disabled}
                    onClick={() => onRemove(index)}
                    className="flex size-5 shrink-0 items-center justify-center rounded-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
                  >
                    <X className="size-3.5" />
                  </button>
                ) : null}
              </div>
              <div
                className={`whitespace-pre-wrap break-words ${comment ? "text-muted-foreground" : "text-foreground"}`}
                data-locale-skip
              >
                {text}
              </div>
              {comment ? (
                <div className="mt-1 text-sm leading-6 text-foreground">
                  <span className="mr-1.5 text-xs font-medium text-primary/80">{t("批注")}</span>
                  <span className="whitespace-pre-wrap break-words" data-locale-skip>
                    {comment}
                  </span>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
