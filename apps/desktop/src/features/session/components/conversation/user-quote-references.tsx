import { useState } from "react";
import { ChevronDown, Quote, X } from "lucide-react";

import { t, useLocaleStore } from "@/lib/i18n";

/** Keeps persisted quote excerpts inspectable without overwhelming the user's own message. */
export function UserQuoteReferences({
  quotes,
  onRemove,
  disabled = false,
}: {
  readonly quotes: readonly string[];
  readonly onRemove?: (index: number) => void;
  readonly disabled?: boolean;
}) {
  useLocaleStore((state) => state.locale);
  const [expanded, setExpanded] = useState(false);
  if (quotes.length === 0) return null;
  return (
    <div className="mt-2 min-w-0 border-t border-foreground/10 pt-1.5 text-xs">
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={t(expanded ? "收起引用" : "展开引用")}
        onClick={() => setExpanded((current) => !current)}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Quote className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="shrink-0">{t("引用内容 · {count} 段", { count: quotes.length })}</span>
        {!expanded ? (
          <span className="min-w-0 flex-1 truncate" data-locale-skip>
            {quotes[0]?.replace(/\s+/g, " ").slice(0, 56)}
          </span>
        ) : null}
        <ChevronDown
          className={`size-3.5 shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      {expanded ? (
        <div className="mt-2 max-h-40 space-y-2 overflow-y-auto">
          {quotes.map((text, index) => (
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
              <div className="whitespace-pre-wrap break-words text-foreground" data-locale-skip>
                {text}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
