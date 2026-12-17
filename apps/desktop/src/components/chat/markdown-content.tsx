import { invoke, isTauri } from "@tauri-apps/api/core";
import { message } from "@tauri-apps/plugin-dialog";
import { isValidElement, memo, useMemo, type ComponentProps, type ReactNode } from "react";
import { defaultUrlTransform } from "react-markdown";
import {
  Streamdown,
  type defaultComponents as streamdownComponents,
  useIsCodeFenceIncomplete,
  type Components,
} from "streamdown";

import { MarkdownCodeBlock } from "./markdown-code-block";
import { MarkdownMermaid } from "./markdown-mermaid";
import {
  markdownPlugins,
  markdownRehypePlugins,
  markdownRemarkPlugins,
  restoreMarkdownFileLink,
} from "./markdown-plugins";
import { t } from "@/lib/i18n";
import { parseLocalFileLink } from "@/lib/local-file-link";

/**
 * 对齐现有聊天字号，只向 DOM 传入明确允许的属性；原始 HTML 仍以文本展示。
 * pre 保留 Streamdown 的块标记逻辑，代码和图表分别使用对应的插件渲染入口。
 */
const defaultComponents: Components = {
  p: (props) => <p className="my-2.5 leading-6 first:mt-0 last:mb-0">{props.children}</p>,
  h1: (props) => (
    <h1 className="mt-5 mb-2.5 text-lg font-semibold tracking-tight first:mt-0">
      {props.children}
    </h1>
  ),
  h2: (props) => (
    <h2 className="mt-5 mb-2 text-base font-semibold tracking-tight first:mt-0">
      {props.children}
    </h2>
  ),
  h3: (props) => (
    <h3 className="mt-4 mb-1.5 text-sm font-semibold tracking-tight first:mt-0">
      {props.children}
    </h3>
  ),
  h4: (props) => <h4 className="mt-3 mb-1.5 text-sm font-medium first:mt-0">{props.children}</h4>,
  ul: (props) => <ul className="my-2 list-disc space-y-1 pl-5">{props.children}</ul>,
  ol: (props) => <ol className="my-2 list-decimal space-y-1 pl-5">{props.children}</ol>,
  li: (props) => <li className="leading-6 [&>p]:my-0">{props.children}</li>,
  blockquote: (props) => (
    <blockquote className="my-2.5 border-l-2 border-foreground/20 pl-3 text-muted-foreground">
      {props.children}
    </blockquote>
  ),
  a: (props) => <MarkdownAnchor href={props.href}>{props.children}</MarkdownAnchor>,
  hr: () => <hr className="my-4 border-t border-border/80" />,
  code: MarkdownCode,
  table: (props) => (
    <div className="my-2.5 overflow-x-auto rounded-lg border border-border/80">
      <table className="w-full border-collapse text-xs">{props.children}</table>
    </div>
  ),
  th: (props) => (
    <th className="border-b border-border/80 bg-surface-subtle px-2.5 py-1.5 text-left font-medium text-foreground">
      {props.children}
    </th>
  ),
  td: (props) => (
    <td className="border-t border-border/60 px-2.5 py-1.5 align-top">{props.children}</td>
  ),
  img: (props) => (
    <img
      src={props.src}
      alt={props.alt ?? ""}
      className="my-2 max-h-80 max-w-full rounded-md border"
    />
  ),
  input: (props) => (
    <input
      type={props.type}
      checked={props.checked ?? false}
      disabled
      readOnly
      className="mr-1.5 size-3.5 align-[-2px]"
    />
  ),
  strong: (props) => <strong className="font-semibold">{props.children}</strong>,
};

/** 使用公开块标记区分行内代码、普通围栏和 Mermaid，保留输入代码的原始文本。 */
function MarkdownCode({
  children,
  className,
  ...props
}: ComponentProps<typeof streamdownComponents.code> & { readonly "data-block"?: string }) {
  const incomplete = useIsCodeFenceIncomplete();
  if (!("data-block" in props)) {
    return (
      <code className="rounded-md border border-border/70 bg-surface-subtle px-1.5 py-0.5 font-mono text-[0.8125em] text-foreground">
        {children}
      </code>
    );
  }
  const language = /language-([^\s]+)/.exec(className ?? "")?.[1] ?? "text";
  const code =
    typeof children === "string"
      ? children
      : isValidElement<{ children?: ReactNode }>(children) &&
          typeof children.props.children === "string"
        ? children.props.children
        : "";
  return language === "mermaid" ? (
    <MarkdownMermaid code={code} isIncomplete={incomplete} />
  ) : (
    <MarkdownCodeBlock code={code} language={language} isIncomplete={incomplete} />
  );
}

interface MarkdownContentProps {
  readonly text: string;
  /** 仅正在生成的助手正文启用不完整语法修补；文档与历史使用静态解析。 */
  readonly streaming?: boolean;
  /** Returns true when the local destination was handled, including validation errors. */
  readonly onFileLinkClick?: (target: string) => boolean;
}

/** 项目文件交给工作区；桌面端的 HTTP(S) 由系统浏览器打开，失败时提示。 */
function MarkdownAnchor({
  href,
  children,
  onFileLinkClick,
}: Pick<ComponentProps<"a">, "href" | "children"> & Pick<MarkdownContentProps, "onFileLinkClick">) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-brand underline decoration-brand/45 underline-offset-3 transition-colors hover:decoration-brand"
      onClick={(event) => {
        if (!href || event.defaultPrevented) return;
        if (onFileLinkClick?.(href)) {
          event.preventDefault();
        } else if (isTauri() && /^https?:\/\//i.test(href)) {
          event.preventDefault();
          void invoke("open_external_url", { url: href }).catch(() =>
            message(t("无法在浏览器中打开此链接。"), { kind: "error" }).catch(() => undefined),
          );
        }
      }}
    >
      {children}
    </a>
  );
}

/**
 * 共用的安全 Markdown 入口，组合代码高亮、公式、CJK 与 Mermaid。
 * 保留本地链接处理和可选文本边界；稳定内容由 memo 避免随流式列表重复解析。
 */
export const MarkdownContent = memo(function MarkdownContent({
  text,
  streaming = false,
  onFileLinkClick,
}: MarkdownContentProps) {
  const components = useMemo<Components>(
    () =>
      onFileLinkClick
        ? {
            ...defaultComponents,
            a: (props) => (
              <MarkdownAnchor href={props.href} onFileLinkClick={onFileLinkClick}>
                {props.children}
              </MarkdownAnchor>
            ),
          }
        : defaultComponents,
    [onFileLinkClick],
  );
  return (
    <div className="min-w-0 select-text" data-locale-skip>
      <Streamdown
        mode={streaming ? "streaming" : "static"}
        isAnimating={streaming}
        parseIncompleteMarkdown={streaming}
        plugins={markdownPlugins}
        remarkPlugins={markdownRemarkPlugins}
        rehypePlugins={markdownRehypePlugins}
        components={components}
        urlTransform={transformMarkdownUrl}
        controls={false}
        lineNumbers={false}
        codeBlockMaxHeight={0}
        className="markdown-content min-w-0 space-y-0"
      >
        {text}
      </Streamdown>
    </div>
  );
});

/** 解封通过消毒链的本地目标；其他链接沿用原有协议过滤。 */
function transformMarkdownUrl(value: string, key: string): string {
  const target = (key === "href" ? restoreMarkdownFileLink(value) : value).trim();
  if (key === "href" && parseLocalFileLink(target)) {
    // Keep filename:line links relative so browsers never interpret them as a protocol.
    if (/^[a-z][a-z\d+.-]*:/i.test(target) && !/^(file:|[a-z]:[\\/])/i.test(target))
      return `./${target}`;
    return target;
  }
  return defaultUrlTransform(target);
}
