import { invoke, isTauri } from "@tauri-apps/api/core";
import { message } from "@tauri-apps/plugin-dialog";
import { FileCode2, FileText } from "lucide-react";
import { isValidElement, memo, useMemo, type ComponentProps, type ReactNode } from "react";
import { defaultUrlTransform } from "react-markdown";
import {
  Streamdown,
  type defaultComponents as streamdownComponents,
  useIsCodeFenceIncomplete,
  type Components,
} from "streamdown";

import { MarkdownBlockquote } from "./markdown-callout";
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

type MarkdownVariant = "chat" | "document";

const CODE_FILE_EXTENSION =
  /\.(?:[cm]?[jt]sx?|json|ya?ml|toml|rs|py|go|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|zsh|bash|sql|css|scss|less|html|xml|svg|vue|svelte|graphql|prisma)$/i;

function ChatParagraph(props: ComponentProps<typeof streamdownComponents.p>) {
  return <p className="my-2.5 leading-6 first:mt-0 last:mb-0">{props.children}</p>;
}

function DocumentParagraph(props: ComponentProps<typeof streamdownComponents.p>) {
  return <p className="my-3 leading-7 text-foreground/90 first:mt-0 last:mb-0">{props.children}</p>;
}

/**
 * 构建指定排版变体的安全组件映射；只向 DOM 传入明确允许的属性，原始 HTML 仍以文本展示。
 * pre 保留 Streamdown 的块标记逻辑，代码和图表分别使用对应的插件渲染入口。
 */
function buildMarkdownComponents(
  variant: MarkdownVariant,
  onFileLinkClick?: (target: string) => boolean,
): Components {
  const isDocument = variant === "document";
  const paragraphComponent = isDocument ? DocumentParagraph : ChatParagraph;

  return {
    p: paragraphComponent,
    h1: (props) => (
      <h1
        className={
          isDocument
            ? "mt-6 mb-4 border-b border-border/60 pb-2.5 text-xl font-semibold tracking-tight text-foreground first:mt-0"
            : "mt-5 mb-2.5 text-lg font-semibold tracking-tight first:mt-0"
        }
      >
        {props.children}
      </h1>
    ),
    h2: (props) => (
      <h2
        className={
          isDocument
            ? "mt-7 mb-3 text-base font-semibold tracking-tight text-foreground first:mt-0"
            : "mt-5 mb-2 text-base font-semibold tracking-tight first:mt-0"
        }
      >
        {props.children}
      </h2>
    ),
    h3: (props) => (
      <h3
        className={
          isDocument
            ? "mt-5 mb-2 text-sm font-semibold tracking-tight text-foreground first:mt-0"
            : "mt-4 mb-1.5 text-sm font-semibold tracking-tight first:mt-0"
        }
      >
        {props.children}
      </h3>
    ),
    h4: (props) => (
      <h4
        className={
          isDocument
            ? "mt-4 mb-1.5 text-sm font-medium text-foreground first:mt-0"
            : "mt-3 mb-1.5 text-sm font-medium first:mt-0"
        }
      >
        {props.children}
      </h4>
    ),
    ul: (props) => (
      <ul
        className={isDocument ? "my-3 list-disc space-y-2 pl-5" : "my-2 list-disc space-y-1 pl-5"}
      >
        {props.children}
      </ul>
    ),
    ol: (props) => (
      <ol
        className={
          isDocument ? "my-3 list-decimal space-y-2 pl-5" : "my-2 list-decimal space-y-1 pl-5"
        }
      >
        {props.children}
      </ol>
    ),
    li: (props) => (
      <li
        className={
          isDocument
            ? "leading-7 text-foreground/90 [&>ol]:my-1.5 [&>p]:my-1 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0 [&>ul]:my-1.5"
            : "leading-6 [&>p]:my-0"
        }
      >
        {props.children}
      </li>
    ),
    blockquote: (props) => (
      <MarkdownBlockquote paragraphComponent={paragraphComponent}>
        {props.children}
      </MarkdownBlockquote>
    ),
    a: (props) => (
      <MarkdownAnchor href={props.href} {...(onFileLinkClick ? { onFileLinkClick } : {})}>
        {props.children}
      </MarkdownAnchor>
    ),
    hr: () => (
      <hr
        className={isDocument ? "my-6 border-t border-border/70" : "my-4 border-t border-border/80"}
      />
    ),
    code: MarkdownCode,
    table: (props) => (
      <div
        className={
          isDocument
            ? "my-4 overflow-x-auto rounded-lg border border-border/80"
            : "my-2.5 overflow-x-auto rounded-lg border border-border/80"
        }
      >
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
    strong: (props) => <strong className="font-semibold text-foreground">{props.children}</strong>,
  };
}

const defaultVariantComponents: Readonly<Record<MarkdownVariant, Components>> = {
  chat: buildMarkdownComponents("chat"),
  document: buildMarkdownComponents("document"),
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
      <code className="rounded bg-muted/80 px-1.5 py-0.5 font-mono text-[0.84em] break-words text-foreground">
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
  /** chat 用于紧凑对话消息；document 用于计划与文档预览，提供更清晰的标题与行距层级。 */
  readonly variant?: MarkdownVariant;
  /** Returns true when the local destination was handled, including validation errors. */
  readonly onFileLinkClick?: (target: string) => boolean;
}

/** 项目文件交给工作区并以文件 Chip 展示；桌面端的 HTTP(S) 由系统浏览器打开，失败时提示。 */
function MarkdownAnchor({
  href,
  children,
  onFileLinkClick,
}: Pick<ComponentProps<"a">, "href" | "children"> & Pick<MarkdownContentProps, "onFileLinkClick">) {
  const localFile = href && onFileLinkClick ? parseLocalFileLink(href) : null;
  const FileIcon = localFile && CODE_FILE_EXTENSION.test(localFile.path) ? FileCode2 : FileText;
  const title = localFile
    ? localFile.line !== null
      ? `${localFile.path}:${localFile.line}`
      : localFile.path
    : undefined;

  return (
    <a
      href={href}
      title={title}
      target={localFile ? undefined : "_blank"}
      rel={localFile ? undefined : "noreferrer"}
      className={
        localFile
          ? "inline-flex max-w-full items-center gap-1 rounded-md border border-brand/20 bg-brand/[0.07] px-1.5 py-0.5 align-baseline font-mono text-[0.82em] leading-snug font-medium text-brand no-underline transition-colors hover:border-brand/35 hover:bg-brand/[0.13] [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-inherit"
          : "font-medium text-brand underline decoration-brand/45 underline-offset-3 transition-colors hover:decoration-brand"
      }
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
      {localFile ? <FileIcon className="size-3.5 shrink-0 opacity-85" aria-hidden="true" /> : null}
      <span className={localFile ? "min-w-0 break-words" : undefined}>{children}</span>
    </a>
  );
}

/**
 * 共用的安全 Markdown 入口，组合代码高亮、公式、CJK、告警块与 Mermaid。
 * 保留本地链接处理和可选文本边界；稳定内容由 memo 避免随流式列表重复解析。
 */
export const MarkdownContent = memo(function MarkdownContent({
  text,
  streaming = false,
  variant = "chat",
  onFileLinkClick,
}: MarkdownContentProps) {
  const components = useMemo<Components>(
    () =>
      onFileLinkClick
        ? buildMarkdownComponents(variant, onFileLinkClick)
        : defaultVariantComponents[variant],
    [variant, onFileLinkClick],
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
