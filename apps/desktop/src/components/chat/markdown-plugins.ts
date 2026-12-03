import type * as MermaidPluginModule from "@streamdown/mermaid";
import { code } from "@streamdown/code";
import { cjk } from "@streamdown/cjk";
import { math } from "@streamdown/math";
import {
  defaultRehypePlugins,
  defaultRemarkPlugins,
  type PluginConfig,
  type StreamdownProps,
} from "streamdown";
import remarkBreaks from "remark-breaks";

import { parseLocalFileLink } from "@/lib/local-file-link";

const FILE_LINK_PREFIX = "#meerkat-file-link=";
let mermaidModule: Promise<typeof MermaidPluginModule> | undefined;

/** 只在实际绘图时加载 Mermaid；初始化配置保存在本次实例内，避免提前加载图表引擎。 */
const mermaid: NonNullable<PluginConfig["mermaid"]> = {
  name: "mermaid",
  type: "diagram",
  language: "mermaid",
  getMermaid(config) {
    let currentConfig = config;
    return {
      initialize(nextConfig) {
        currentConfig = nextConfig;
      },
      async render(id, source) {
        const module = await (mermaidModule ??= import("@streamdown/mermaid").catch((error) => {
          // 允许显式重试重新加载失败的本地分块，而不是复用已拒绝的 Promise。
          mermaidModule = undefined;
          throw error;
        }));
        // Streamdown 的透传配置比 Mermaid 的枚举类型更宽，此处连接同一公开配置契约。
        const options = currentConfig as Parameters<typeof module.mermaid.getMermaid>[0];
        return module.mermaid.getMermaid(options).render(id, source);
      },
    };
  },
};

/** 共用预览与对话使用同一套插件；CJK 与公式的处理顺序由 Streamdown 组合。 */
export const markdownPlugins = { code, cjk, math, mermaid } satisfies PluginConfig;

interface MarkdownLinkNode {
  type: string;
  url?: string;
  children?: MarkdownLinkNode[];
}

/** 在消毒前将合法本地目标封装为片段 URL，避免开放 file 或盘符等额外协议。 */
function remarkLocalFileLinks() {
  return (tree: MarkdownLinkNode): void => {
    const visit = (node: MarkdownLinkNode): void => {
      if (
        (node.type === "link" || node.type === "definition") &&
        node.url &&
        parseLocalFileLink(node.url)
      ) {
        node.url = `${FILE_LINK_PREFIX}${encodeURIComponent(node.url)}`;
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/** 仅解封能通过本地链接解析的目标；伪造或损坏的内部 URL 不转成可导航协议。 */
export function restoreMarkdownFileLink(url: string): string {
  if (!url.startsWith(FILE_LINK_PREFIX)) return url;
  try {
    const target = decodeURIComponent(url.slice(FILE_LINK_PREFIX.length));
    return parseLocalFileLink(target) ? target : "";
  } catch {
    return "";
  }
}

export const markdownRemarkPlugins: NonNullable<StreamdownProps["remarkPlugins"]> = [
  ...Object.values(defaultRemarkPlugins),
  remarkBreaks,
  remarkLocalFileLinks,
];

// 不启用 raw：Streamdown 会将 HTML 节点转为文本；保留原有消毒和 URL 加固。
export const markdownRehypePlugins: NonNullable<StreamdownProps["rehypePlugins"]> = Object.entries(
  defaultRehypePlugins,
)
  .filter(([name]) => name !== "raw")
  .map(([, plugin]) => plugin);
