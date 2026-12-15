type MessageEntry = string | Readonly<{ en: string; "zh-CN": string }>;

const MAX_PATTERN_TEXT_LENGTH = 64;
const EN_DYNAMIC_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^第 (\d+) 次变更$/u, "Change $1"],
  [/^文件变更 · (\d+) 个文件$/u, "File changes · $1 files"],
  [/^(\d+) 个文件已更改$/u, "$1 files changed"],
  [/^已完成 (\d+)\/(\d+)$/u, "$1/$2 completed"],
  [/^已选择 (\d+) 个$/u, "$1 selected"],
  [/^(\d+) 个问题$/u, "$1 questions"],
  [/^(\d+) 个待办$/u, "$1 tasks"],
  [/^第 (\d+) \/ (\d+) 步$/u, "Step $1 / $2"],
];
const ZH_DYNAMIC_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Change (\d+)$/u, "第 $1 次变更"],
  [/^File changes · (\d+) files$/u, "文件变更 · $1 个文件"],
  [/^(\d+) files changed$/u, "$1 个文件已更改"],
  [/^(\d+)\/(\d+) completed$/u, "已完成 $1/$2"],
  [/^(\d+) selected$/u, "已选择 $1 个"],
  [/^(\d+) questions$/u, "$1 个问题"],
  [/^(\d+) tasks$/u, "$1 个待办"],
  [/^Step (\d+) \/ (\d+)$/u, "第 $1 / $2 步"],
];

/**
 * 预构建 DOM 文本的双向 O(1) 查找表，避免 `LocaleProvider` 每次变更线性遍历词典。
 *
 * @param messages - 已注册的全部界面文案词典。
 * @returns 按目标语言翻译单个文本节点或属性值的纯函数。
 */
export function createDomTextTranslator(
  messages: Readonly<Record<string, MessageEntry>>,
): (value: string, locale: "en" | "zh-CN") => string {
  const zhToEn = new Map<string, string>();
  const enToZh = new Map<string, string>();
  for (const [key, message] of Object.entries(messages)) {
    const en = typeof message === "string" ? message : message.en;
    const zh = typeof message === "string" ? message : message["zh-CN"];
    if (!zhToEn.has(zh)) zhToEn.set(zh, en);
    if (!zhToEn.has(key)) zhToEn.set(key, en);
    if (!enToZh.has(en)) enToZh.set(en, zh);
  }
  return (value, locale) => {
    const trimmed = value.trim();
    if (!trimmed) return value;
    const direct = (locale === "en" ? zhToEn : enToZh).get(trimmed);
    if (direct !== undefined) return direct === trimmed ? value : value.replace(trimmed, direct);
    if (trimmed.length > MAX_PATTERN_TEXT_LENGTH) return value;
    const patterns = locale === "en" ? EN_DYNAMIC_PATTERNS : ZH_DYNAMIC_PATTERNS;
    for (const [pattern, replacement] of patterns) {
      if (pattern.test(trimmed))
        return value.replace(trimmed, trimmed.replace(pattern, replacement));
    }
    return value;
  };
}
