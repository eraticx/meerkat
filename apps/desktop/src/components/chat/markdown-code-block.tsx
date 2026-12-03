import { useEffect, useRef, useState, type ReactNode } from "react";
import { CodeBlock } from "streamdown";
import { AlertCircle, Check, Copy, LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";

/**
 * 复制 getText 返回的原始内容；空目标不写入剪贴板，失败时允许重试。
 * 操作与状态反馈不参与正文引用，成功或失败反馈在短暂展示后复位。
 */
export function MarkdownCopyButton({
  getText,
}: {
  readonly getText: () => string | null | undefined;
}) {
  const { t } = useTranslation();
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "error">("idle");

  useEffect(() => {
    if (copyState !== "copied" && copyState !== "error") return;
    const timeout = window.setTimeout(() => setCopyState("idle"), 1800);
    return () => window.clearTimeout(timeout);
  }, [copyState]);

  /** 从调用方读取原文，避免把操作按钮和反馈文案写入剪贴板。 */
  const copyCode = async (): Promise<void> => {
    const text = getText();
    if (!text) return;
    setCopyState("copying");
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  };

  const label = t(
    copyState === "copied" ? "已复制" : copyState === "error" ? "复制失败，请重试。" : "复制代码",
  );

  return (
    <div data-response-quote-excluded className="select-none">
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        title={label}
        aria-label={label}
        disabled={copyState === "copying"}
        className="text-muted-foreground hover:bg-background/80"
        onClick={() => void copyCode()}
      >
        {copyState === "copying" ? (
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
        ) : copyState === "copied" ? (
          <Check className="size-3.5 text-primary" aria-hidden="true" />
        ) : copyState === "error" ? (
          <AlertCircle className="size-3.5 text-destructive" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" aria-hidden="true" />
        )}
      </Button>
      <span role="status" className="sr-only">
        {copyState === "copied" || copyState === "error" ? label : ""}
      </span>
    </div>
  );
}

/**
 * 展示带原文复制入口的代码；传入 code 时由 Streamdown 插件高亮，未知语言回退纯文本。
 * children 保留普通源码回退的调用方式，长行沿用既有折行语义。
 */
export function MarkdownCodeBlock({
  children,
  code,
  language = "text",
  isIncomplete = false,
}: {
  readonly children?: ReactNode;
  readonly code?: string;
  readonly language?: string;
  readonly isIncomplete?: boolean;
}) {
  const content = useRef<HTMLPreElement>(null);
  return (
    <div className="markdown-code relative my-2 min-w-0">
      {code === undefined ? (
        <pre
          ref={content}
          className="rounded-md border bg-muted/50 p-3 pr-12 font-mono text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] [&_code]:border-0 [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit"
        >
          {children}
        </pre>
      ) : (
        <CodeBlock
          code={code}
          language={language}
          isIncomplete={isIncomplete}
          lineNumbers={false}
        />
      )}
      <div className="absolute top-2 right-2">
        <MarkdownCopyButton getText={() => code ?? content.current?.textContent} />
      </div>
    </div>
  );
}
