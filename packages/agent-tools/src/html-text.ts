const REMOVED_BLOCKS = /<(script|style|svg|noscript|template|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const MAIN_CONTENT = /<(main|article)\b[^>]*>([\s\S]*?)<\/\1\s*>/i;
const BODY_CONTENT = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i;
const TITLE_CONTENT = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i;
const BLOCK_END =
  /<\/(?:address|article|aside|blockquote|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)\s*>/gi;
const LINE_BREAK = /<(?:br|hr)\b[^>]*\/?\s*>/gi;
const LIST_ITEM = /<li\b[^>]*>/gi;
const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const COMMENT = /<!--[\s\S]*?-->/g;
const TAG = /<[^>]*>/g;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

/** Readable text and optional document title extracted from one static HTML response. */
export interface ExtractedHtmlText {
  title?: string;
  content: string;
}

/** Readable Markdown and optional document title extracted from one static HTML response. */
export interface ExtractedHtmlMarkdown {
  title?: string;
  content: string;
}

/**
 * Converts bounded static HTML into readable text without executing page code.
 *
 * This intentionally favors predictable plain text over browser-faithful rendering. Script,
 * style, SVG and other non-content blocks are removed before tags and common entities are decoded.
 *
 * @param html - Complete or size-limited HTML response text.
 * @param baseUrl - Final response URL used to resolve relative public links.
 * @returns Readable page content and the decoded title when present.
 */
export function extractHtmlText(html: string, baseUrl: URL): ExtractedHtmlText {
  const title = extractFragment(TITLE_CONTENT.exec(html)?.[1] ?? "");
  const content = extractFragment(preservePublicLinks(readContentFragment(html), baseUrl));
  return { ...(title ? { title } : {}), content };
}

/**
 * Converts bounded static HTML into lightweight Markdown without executing page code.
 *
 * @param html - Complete HTML response text within the caller's response limit.
 * @param baseUrl - Final response URL used to resolve relative public links and images.
 * @returns Markdown page content and the decoded document title when present.
 */
export function extractHtmlMarkdown(html: string, baseUrl: URL): ExtractedHtmlMarkdown {
  const title = extractFragment(TITLE_CONTENT.exec(html)?.[1] ?? "");
  const protectedBlocks: string[] = [];
  const protect = (value: string): string => {
    const token = protectedBlockToken(protectedBlocks.length);
    protectedBlocks.push(value);
    return token;
  };
  let content = readContentFragment(html)
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_match, value: string) => {
      const code = extractCodeFragment(value).replaceAll("```", "` ` `");
      return protect(`\n\n\`\`\`\n${code}\n\`\`\`\n\n`);
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code\s*>/gi, (_match, value: string) => {
      const code = extractFragment(value).replaceAll("`", "\\`");
      return protect(`\`${code}\``);
    })
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_match, attributes: string, label: string) => {
      const text = extractFragment(label);
      const url = readPublicResourceUrl(attributes, "href", baseUrl);
      return url && text ? `[${text}](${url})` : text;
    })
    .replace(/<img\b([^>]*)\/?\s*>/gi, (_match, attributes: string) => {
      const url = readPublicResourceUrl(attributes, "src", baseUrl);
      const alt = readAttribute(attributes, "alt");
      return url ? `![${alt}](${url})` : alt;
    })
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_match, level: string, value: string) => {
      return `\n\n${"#".repeat(Number(level))} ${extractFragment(value)}\n\n`;
    })
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, "**$2**")
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, "*$2*")
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote\s*>/gi, (_match, value: string) => {
      const quote = extractFragment(value)
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      return `\n\n${quote}\n\n`;
    })
    .replace(/<hr\b[^>]*\/?\s*>/gi, "\n\n---\n\n")
    .replace(LINE_BREAK, "\n")
    .replace(LIST_ITEM, "\n- ")
    .replace(BLOCK_END, "\n\n")
    .replace(TAG, " ");

  content = decodeEntities(content)
    .replaceAll("\r", "")
    .replace(/[\t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  for (const [index, block] of protectedBlocks.entries()) {
    content = content.replaceAll(protectedBlockToken(index), block);
  }
  return { ...(title ? { title } : {}), content };
}

function protectedBlockToken(index: number): string {
  return `MEERKAT_WEBFETCH_PROTECTED_${String(index)}_BLOCK`;
}

function readContentFragment(html: string): string {
  const withoutNonContent = html.replace(COMMENT, "").replace(REMOVED_BLOCKS, "");
  return (
    MAIN_CONTENT.exec(withoutNonContent)?.[2] ??
    BODY_CONTENT.exec(withoutNonContent)?.[1] ??
    withoutNonContent
  );
}

function preservePublicLinks(value: string, baseUrl: URL): string {
  return value.replace(ANCHOR, (_match, attributes: string, label: string) => {
    const url = readPublicResourceUrl(attributes, "href", baseUrl);
    return url ? `${label} (${url})` : label;
  });
}

function readPublicResourceUrl(attributes: string, name: string, baseUrl: URL): string | null {
  const value = readAttribute(attributes, name);
  if (!value) return null;
  try {
    const url = new URL(value, baseUrl);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function readAttribute(attributes: string, name: string): string {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`, "i");
  const match = pattern.exec(attributes);
  return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

function extractFragment(value: string): string {
  return decodeEntities(
    value
      .replace(LINE_BREAK, "\n")
      .replace(LIST_ITEM, "\n- ")
      .replace(BLOCK_END, "\n")
      .replace(TAG, " "),
  )
    .replaceAll("\r", "")
    .replace(/[\t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractCodeFragment(value: string): string {
  return decodeEntities(value.replace(TAG, " ")).replaceAll("\r", "").trim();
}

function decodeEntities(value: string): string {
  return value.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/gi, (entity, name: string) => {
    if (name.startsWith("#")) {
      const hexadecimal = name[1]?.toLowerCase() === "x";
      const codePoint = Number.parseInt(name.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
      return Number.isSafeInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : entity;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
  });
}
