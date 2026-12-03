import { useState } from "react";
import { ChevronDown, ChevronUp, Quote, X } from "lucide-react";

import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { t, useLocaleStore } from "@/lib/i18n";

/** Displays full draft references on demand without expanding the message editor. */
export function DraftQuotes({ workspace }: { readonly workspace: SessionWorkspace }) {
  useLocaleStore((state) => state.locale);
  if (workspace.quotes.length === 0) return null;
  const totalLength = workspace.quotes.reduce((sum, quote) => sum + quote.text.length, 0);
  return (
    <div className="mb-2 min-w-0 border-b border-border/40 pb-2">
      <div className="max-h-36 space-y-1 overflow-y-auto">
        {workspace.quotes.map((quote, index) => (
          <DraftQuoteRow
            key={quote.id}
            quote={quote}
            index={index}
            disabled={workspace.isMutating}
            onRemove={() => workspace.removeQuote(quote.id)}
          />
        ))}
      </div>
      {totalLength >= 4000 ? (
        <p className="mt-1 text-xs text-muted-foreground">{t("长引用会占用较多上下文")}</p>
      ) : null}
    </div>
  );
}

function DraftQuoteRow({
  quote,
  index,
  disabled,
  onRemove,
}: {
  readonly quote: SessionWorkspace["quotes"][number];
  readonly index: number;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const preview = quote.text.replace(/\s+/g, " ").slice(0, 80);
  return (
    <div className="min-w-0 border-l-2 border-primary/40 bg-muted/30 px-2 py-1.5">
      <div className="flex min-w-0 items-center gap-1.5 text-xs">
        <Quote className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="shrink-0 font-medium">{t("引用 {index}", { index: index + 1 })}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground" data-locale-skip>
          {preview}
        </span>
        <span className="shrink-0 text-muted-foreground">
          {t("{count} 字", { count: quote.text.length })}
        </span>
        <button
          type="button"
          title={t(expanded ? "收起引用" : "展开引用")}
          aria-label={t(expanded ? "收起引用" : "展开引用")}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
        </button>
        <button
          type="button"
          title={t("移除引用 {index}", { index: index + 1 })}
          aria-label={t("移除引用 {index}", { index: index + 1 })}
          disabled={disabled}
          onClick={onRemove}
          className="flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        >
          <X className="size-3.5" />
        </button>
      </div>
      {expanded ? (
        <div
          className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words pl-5 text-xs leading-5 text-foreground"
          data-locale-skip
        >
          {quote.text}
        </div>
      ) : null}
    </div>
  );
}
