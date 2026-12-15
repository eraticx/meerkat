import type {
  CodeHighlighterPlugin,
  HighlightOptions,
  HighlightResult,
  ThemeInput,
} from "@streamdown/code";
import {
  bundledLanguages,
  bundledLanguagesInfo,
  createHighlighter,
  createJavaScriptRegexEngine,
  type BundledLanguage,
  type BundledTheme,
  type Highlighter,
  type TokensResult,
} from "shiki";

const DEFAULT_THEMES: [BundledTheme, BundledTheme] = ["github-light", "github-dark"];
/** 有界 LRU 缓存上限，避免长编程会话在全局累积数十万个 Shiki token 对象。 */
const MAX_CACHE_ENTRIES = 160;
const MAX_CACHE_COST = 40_000;
const MAX_CACHEABLE_CODE_LENGTH = 32_768;
const CHARS_PER_COST_UNIT = 64;

const regexEngine = createJavaScriptRegexEngine({ forgiving: true });

const languageAliases: Readonly<Record<string, BundledLanguage>> = Object.fromEntries(
  bundledLanguagesInfo.flatMap((info) =>
    (info.aliases ?? []).map((alias) => [alias, info.id as BundledLanguage] as const),
  ),
);
const supportedLanguageSet = new Set<string>(Object.keys(bundledLanguages));
const supportedLanguageList = Object.keys(bundledLanguages) as BundledLanguage[];

interface CachedHighlight {
  readonly cost: number;
  readonly result: HighlightResult;
}

interface ActiveStreamState {
  readonly scopeKey: string;
  readonly prefix: string;
  readonly rows: TokensResult["tokens"];
  readonly grammarState: TokensResult["grammarState"];
}

let sharedHighlighterPromise: Promise<Highlighter> | undefined;
const loadingLanguages = new Map<string, Promise<void>>();
const loadingThemes = new Map<string, Promise<void>>();
const highlightCache = new Map<string, CachedHighlight>();
let highlightCacheCost = 0;
let activeStream: ActiveStreamState | null = null;

function resolveLanguage(language: string): string {
  const normalized = language.trim().toLowerCase();
  return languageAliases[normalized] ?? normalized;
}

function themeKey(theme: ThemeInput): string {
  return typeof theme === "string" ? theme : (theme.name ?? "custom");
}

function makeCacheKey(code: string, language: string, themes: readonly [string, string]): string {
  return `${language}:${themes[0]}:${themes[1]}\n${code}`;
}

function estimateHighlightCost(code: string, result: HighlightResult): number {
  let cost = result.tokens.length + Math.ceil(code.length / CHARS_PER_COST_UNIT);
  for (const row of result.tokens) cost += row.length;
  return cost;
}

function readCachedHighlight(key: string): HighlightResult | undefined {
  const entry = highlightCache.get(key);
  if (!entry) return undefined;
  highlightCache.delete(key);
  highlightCache.set(key, entry);
  return entry.result;
}

function writeCachedHighlight(key: string, code: string, result: HighlightResult): void {
  if (code.length > MAX_CACHEABLE_CODE_LENGTH) return;
  const previous = highlightCache.get(key);
  if (previous) {
    highlightCache.delete(key);
    highlightCacheCost -= previous.cost;
  }
  const cost = estimateHighlightCost(code, result);
  if (cost > MAX_CACHE_COST) return;
  highlightCache.set(key, { cost, result });
  highlightCacheCost += cost;
  while (
    (highlightCacheCost > MAX_CACHE_COST || highlightCache.size > MAX_CACHE_ENTRIES) &&
    highlightCache.size > 1
  ) {
    const oldestKey = highlightCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = highlightCache.get(oldestKey);
    highlightCache.delete(oldestKey);
    if (oldest) highlightCacheCost -= oldest.cost;
  }
}

function getSharedHighlighter(): Promise<Highlighter> {
  return (sharedHighlighterPromise ??= createHighlighter({
    themes: DEFAULT_THEMES,
    langs: [],
    engine: regexEngine,
  }).catch((error) => {
    sharedHighlighterPromise = undefined;
    throw error;
  }));
}

async function ensureThemeLoaded(highlighter: Highlighter, theme: ThemeInput): Promise<void> {
  const name = themeKey(theme);
  if (highlighter.getLoadedThemes().includes(name)) return;
  let pending = loadingThemes.get(name);
  if (!pending) {
    pending = highlighter.loadTheme(theme).finally(() => {
      loadingThemes.delete(name);
    });
    loadingThemes.set(name, pending);
  }
  await pending;
}

async function ensureLanguageLoaded(highlighter: Highlighter, language: string): Promise<string> {
  if (language === "text" || !supportedLanguageSet.has(language)) return "text";
  if (highlighter.getLoadedLanguages().includes(language)) return language;
  let pending = loadingLanguages.get(language);
  if (!pending) {
    pending = highlighter.loadLanguage(language as BundledLanguage).finally(() => {
      loadingLanguages.delete(language);
    });
    loadingLanguages.set(language, pending);
  }
  await pending;
  return highlighter.getLoadedLanguages().includes(language) ? language : "text";
}

function shiftTokenOffsets(rows: TokensResult["tokens"], offset: number): void {
  if (offset === 0) return;
  for (const row of rows) {
    for (const token of row) token.offset += offset;
  }
}

function tokenizeSegment(
  highlighter: Highlighter,
  code: string,
  language: string,
  themes: { readonly light: string; readonly dark: string },
  grammarState: TokensResult["grammarState"],
): TokensResult {
  return highlighter.codeToTokens(code, {
    lang: language as BundledLanguage,
    themes,
    ...(grammarState ? { grammarState } : {}),
  });
}

/** 仅对当前活跃流式块做按行增量高亮；完成后立即释放前缀状态，避免跨块常驻内存。 */
function tokenizeCode(
  highlighter: Highlighter,
  code: string,
  language: string,
  themes: readonly [string, string],
  isIncomplete: boolean,
): HighlightResult {
  const scopeKey = `${language}:${themes[0]}:${themes[1]}`;
  const themePair = { light: themes[0], dark: themes[1] };

  if (!isIncomplete) {
    if (
      activeStream &&
      activeStream.scopeKey === scopeKey &&
      code.startsWith(activeStream.prefix)
    ) {
      const reused = activeStream;
      activeStream = null;
      const tail = tokenizeSegment(
        highlighter,
        code.slice(reused.prefix.length),
        language,
        themePair,
        reused.grammarState,
      );
      shiftTokenOffsets(tail.tokens, reused.prefix.length);
      return { ...tail, tokens: reused.rows.concat(tail.tokens) };
    }
    return tokenizeSegment(highlighter, code, language, themePair, undefined);
  }

  const reused =
    activeStream && activeStream.scopeKey === scopeKey && code.startsWith(activeStream.prefix)
      ? activeStream
      : null;
  let prefix = reused?.prefix ?? "";
  let rows = reused?.rows ?? [];
  let grammarState = reused?.grammarState;
  const stableEnd = code.lastIndexOf("\n") + 1;

  if (stableEnd > prefix.length) {
    const stable = tokenizeSegment(
      highlighter,
      code.slice(prefix.length, stableEnd),
      language,
      themePair,
      grammarState,
    );
    const stableRows = stable.tokens;
    stableRows.pop();
    shiftTokenOffsets(stableRows, prefix.length);
    rows = rows.concat(stableRows);
    grammarState = stable.grammarState;
    prefix = code.slice(0, stableEnd);
    activeStream = { scopeKey, prefix, rows, grammarState };
  }

  const tail = tokenizeSegment(
    highlighter,
    code.slice(prefix.length),
    language,
    themePair,
    grammarState,
  );
  shiftTokenOffsets(tail.tokens, prefix.length);
  return { ...tail, tokens: rows.concat(tail.tokens) };
}

/**
 * 创建单实例、低缓存上限的 Streamdown 代码高亮插件。
 * 与默认 `@streamdown/code` 相比，所有语言共享同一个 Shiki Highlighter 实例，
 * 且缓存严格受限于条目数与 token 成本，避免长编程会话后常驻大量 JS 堆内存。
 */
export function createBoundedCodePlugin(
  themes: [ThemeInput, ThemeInput] = DEFAULT_THEMES,
): CodeHighlighterPlugin {
  return {
    name: "shiki",
    type: "code-highlighter",
    supportsLanguage(language) {
      return supportedLanguageSet.has(resolveLanguage(language));
    },
    getSupportedLanguages() {
      return supportedLanguageList;
    },
    getThemes() {
      return themes;
    },
    highlight(
      { code, language, themes: requestedThemes, isIncomplete = false }: HighlightOptions,
      callback,
    ) {
      const resolved = resolveLanguage(language);
      const targetLanguage = supportedLanguageSet.has(resolved) ? resolved : "text";
      const themeNames: [string, string] = [
        themeKey(requestedThemes[0]),
        themeKey(requestedThemes[1]),
      ];
      const cacheKey = makeCacheKey(code, targetLanguage, themeNames);
      const cached = readCachedHighlight(cacheKey);
      if (cached) return cached;

      void (async () => {
        try {
          const highlighter = await getSharedHighlighter();
          await Promise.all([
            ensureThemeLoaded(highlighter, requestedThemes[0]),
            ensureThemeLoaded(highlighter, requestedThemes[1]),
          ]);
          const loadedLanguage = await ensureLanguageLoaded(highlighter, targetLanguage);
          const existing = readCachedHighlight(cacheKey);
          if (existing) {
            callback?.(existing);
            return;
          }
          const result = tokenizeCode(highlighter, code, loadedLanguage, themeNames, isIncomplete);
          if (!isIncomplete) writeCachedHighlight(cacheKey, code, result);
          callback?.(result);
        } catch (error) {
          console.error("[MarkdownCodeHighlighter] Failed to highlight code:", error);
        }
      })();
      return null;
    },
  };
}

export const markdownCodePlugin = createBoundedCodePlugin();
