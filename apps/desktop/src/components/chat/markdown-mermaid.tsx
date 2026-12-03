import { useEffect, useId, useRef, useState } from "react";
import { LoaderCircle, RotateCcw } from "lucide-react";

import { MarkdownCodeBlock, MarkdownCopyButton } from "./markdown-code-block";
import { markdownPlugins } from "./markdown-plugins";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";

type DiagramState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly svg: string };

/**
 * 闭合围栏后通过官方 Mermaid 插件绘图；未完成或错误时保留源码及原文复制。
 * SVG 仅来自 strict 模式的 Mermaid，异步结果在内容变更或卸载后不回写。
 */
export function MarkdownMermaid({
  code,
  isIncomplete,
}: {
  readonly code: string;
  readonly isIncomplete: boolean;
}) {
  const { t } = useTranslation();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const generation = useRef(0);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<DiagramState>({ status: "loading" });

  useEffect(() => {
    const observer = new MutationObserver(() =>
      setDark(document.documentElement.classList.contains("dark")),
    );
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isIncomplete) return;
    let cancelled = false;
    setState({ status: "loading" });
    const diagram = markdownPlugins.mermaid.getMermaid({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: dark ? "dark" : "neutral",
      fontFamily: "system-ui, sans-serif",
      flowchart: { htmlLabels: false },
    });
    void diagram.render(`mermaid-${id}-${++generation.current}`, code).then(
      ({ svg }) => {
        if (!cancelled) setState({ status: "ready", svg });
      },
      () => {
        if (!cancelled) setState({ status: "error" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [code, isIncomplete, dark, id, attempt]);

  return (
    <div className="my-3 min-w-0 rounded-xl border bg-muted/30 p-3">
      <div
        data-response-quote-excluded
        className="mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground select-none"
      >
        <span>{t(isIncomplete ? "正在生成图表" : "Mermaid 图表")}</span>
        <MarkdownCopyButton getText={() => code} />
      </div>
      {isIncomplete ? (
        <pre className="overflow-x-auto font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {code}
        </pre>
      ) : state.status === "ready" ? (
        <div
          role="img"
          aria-label={t("Mermaid 图表")}
          className="overflow-x-auto rounded-md bg-background p-2 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
          dangerouslySetInnerHTML={{ __html: state.svg }}
        />
      ) : state.status === "loading" ? (
        <div
          data-response-quote-excluded
          role="status"
          className="flex min-h-24 items-center justify-center gap-2 text-xs text-muted-foreground"
        >
          <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
          {t("正在绘制图表")}
        </div>
      ) : (
        <div data-response-quote-excluded className="flex items-center justify-between gap-3">
          <p role="status" className="text-xs text-muted-foreground">
            {t("图表暂时无法显示，可查看源码或重试。")}
          </p>
          <Button variant="ghost" size="xs" onClick={() => setAttempt((value) => value + 1)}>
            <RotateCcw aria-hidden="true" />
            {t("重新尝试")}
          </Button>
        </div>
      )}
      {!isIncomplete ? (
        <details className="mt-2" open={state.status === "error"}>
          <summary
            data-response-quote-excluded
            className="w-fit cursor-pointer text-xs text-muted-foreground select-none"
          >
            {t("查看图表源码")}
          </summary>
          <MarkdownCodeBlock>{code}</MarkdownCodeBlock>
        </details>
      ) : null}
    </div>
  );
}
