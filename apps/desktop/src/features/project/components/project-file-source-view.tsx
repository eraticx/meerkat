import { useLayoutEffect, useMemo, useRef } from "react";
import { FileText } from "lucide-react";

import { t, useLocaleStore } from "@/lib/i18n";

/**
 * Displays numbered source text and highlights a one-based line inside its own scroll container.
 * Invalid or out-of-range lines leave the complete source visible with a status message.
 * A new navigationId restores the location even when the requested line has not changed.
 */
export function ProjectFileSourceView({
  content,
  line,
  navigationId,
  active,
}: {
  readonly content: string;
  readonly line: number;
  readonly navigationId?: string;
  readonly active: boolean;
}) {
  useLocaleStore((state) => state.locale);
  const viewport = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLSpanElement>(null);
  const lines = useMemo(() => content.split(/\r\n|\n|\r/), [content]);
  const numbers = useMemo(() => lines.map((_, index) => index + 1).join("\n"), [lines]);
  const valid = Boolean(content) && Number.isSafeInteger(line) && line > 0 && line <= lines.length;
  const source = useMemo(
    () =>
      valid
        ? {
            before: line > 1 ? `${lines.slice(0, line - 1).join("\n")}\n` : "",
            current: lines[line - 1],
            after: line < lines.length ? `\n${lines.slice(line).join("\n")}` : "",
          }
        : null,
    [lines, line, valid],
  );

  useLayoutEffect(() => {
    const container = viewport.current;
    const element = target.current;
    if (!active || !valid || !container || !element) return;
    // scrollIntoView would also move ancestor scroll areas, including the conversation.
    const offset = element.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTop = Math.max(
      0,
      container.scrollTop + offset - (container.clientHeight - element.offsetHeight) / 2,
    );
    container.scrollLeft = 0;
  }, [active, content, line, navigationId, valid]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!valid ? (
        <p role="status" className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground">
          {t("指定行号无效或超出文件范围。")}
        </p>
      ) : null}
      {!content ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
          <FileText className="size-5" />
          <p>{t("文件内容为空")}</p>
        </div>
      ) : (
        <div ref={viewport} className="min-h-0 flex-1 overflow-auto" data-locale-skip>
          <pre className="flex w-max min-w-full py-4 font-mono text-xs leading-6">
            {/* Keep the gutter and surrounding source as text nodes, even for large previews. */}
            <span
              aria-hidden="true"
              className="sticky left-0 z-10 mr-4 shrink-0 select-none border-r bg-background px-3 text-right text-muted-foreground"
            >
              {numbers}
            </span>
            <code className="block min-w-0 flex-1 pr-4">
              {source ? (
                <>
                  {source.before}
                  <span
                    ref={target}
                    data-source-line={line}
                    className="inline-block min-w-full bg-primary/10"
                  >
                    {source.current || "\u200b"}
                  </span>
                  {source.after}
                </>
              ) : (
                content
              )}
            </code>
          </pre>
        </div>
      )}
    </div>
  );
}
