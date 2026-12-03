import { canvasPromptSchema, type CanvasPrompt } from "@meerkat/protocol";

const REFERENCE_PREFIX = "[[meerkat-ref:";
const referencePattern = /\[\[meerkat-ref:([a-f0-9]{32})\]\]/gu;

/** 固定校验错误不包含模型正文；可安全映射到执行结果码。 */
export class CanvasPromptCandidateError extends Error {
  public constructor(public readonly resultCode: "INVALID_OUTPUT" | "REFERENCE_MISMATCH") {
    super(
      resultCode === "REFERENCE_MISMATCH"
        ? "优化结果改变了引用标签的身份、次数或顺序。"
        : "优化结果为空、过长或包含无效内容。",
    );
    this.name = "CanvasPromptCandidateError";
  }
}

/**
 * 把结构化引用编码为稳定占位符，不读取名称、图片或上游当前内容。
 * @param prompt - 允许重复提及同一引用的结构化提示词。
 * @returns 文本与按出现顺序保留重复项的引用 ID，用于校验本次优化结果。
 * @throws {CanvasPromptCandidateError} 普通文字包含保留的占位符语法时拒绝。
 */
export function encodeCanvasPrompt(prompt: CanvasPrompt): { text: string; referenceIds: string[] } {
  const parsed = canvasPromptSchema.parse(prompt);
  const referenceIds: string[] = [];
  const text = parsed.segments
    .map((segment) => {
      if (segment.type === "text") {
        return segment.text;
      }
      referenceIds.push(segment.referenceId);
      return `${REFERENCE_PREFIX}${segment.referenceId}]]`;
    })
    .join("");
  const encodedIds = [...text.matchAll(referencePattern)].map((match) => match[1]);
  if (
    /\[\[meerkat-ref/iu.test(text.replace(referencePattern, "")) ||
    encodedIds.length !== referenceIds.length ||
    encodedIds.some((id, index) => id !== referenceIds[index])
  )
    throw new CanvasPromptCandidateError("REFERENCE_MISMATCH");
  return { text, referenceIds };
}

/**
 * 规范化单次文本候选，并严格保持原引用的身份、次数和顺序。
 * @param raw - 文本模型的最终正文，不接受截断流的局部文本。
 * @param expectedReferenceIds - 本次已准备提示词的引用序列，包含重复提及。
 * @returns 可存入结果 content 的文本；校验失败时不返回可应用候选。
 * @throws {CanvasPromptCandidateError} 正文或引用不满足约束时拒绝。
 */
export function normalizeCanvasPromptCandidate(
  raw: string,
  expectedReferenceIds: readonly string[],
): string {
  const text = normalizeCandidate(raw);
  const ids = [...text.matchAll(referencePattern)].map((match) => match[1]);
  if (
    ids.length !== expectedReferenceIds.length ||
    ids.some((id, index) => id !== expectedReferenceIds[index])
  )
    throw new CanvasPromptCandidateError("REFERENCE_MISMATCH");
  decodeCanvasPromptCandidate(text, new Set(expectedReferenceIds));
  return text;
}

/**
 * 应用候选时将占位符还原为结构化标签；调用方仍须在事务内校验归属、版本和锁。
 * @param content - 已保存的文本候选正文，原文保持不变。
 * @param availableReferenceIds - 当前目标节点仍有效的引用 ID；失效引用不会被重建。
 * @returns 新提示词草稿，不包含图片内容，也不改变当前图片。
 * @throws {CanvasPromptCandidateError} 正文损坏或任一历史引用已失效时拒绝。
 */
export function decodeCanvasPromptCandidate(
  content: string,
  availableReferenceIds: ReadonlySet<string>,
): CanvasPrompt {
  const text = normalizeCandidate(content);
  const segments: CanvasPrompt["segments"] = [];
  let offset = 0;
  for (const match of text.matchAll(referencePattern)) {
    const referenceId = match[1] ?? "";
    if (!availableReferenceIds.has(referenceId))
      throw new CanvasPromptCandidateError("REFERENCE_MISMATCH");
    if (match.index > offset)
      segments.push({ type: "text", text: text.slice(offset, match.index) });
    segments.push({ type: "reference", referenceId });
    offset = match.index + match[0].length;
  }
  if (offset < text.length) segments.push({ type: "text", text: text.slice(offset) });
  const parsed = canvasPromptSchema.safeParse({ segments });
  if (!parsed.success) throw new CanvasPromptCandidateError("INVALID_OUTPUT");
  return parsed.data;
}

function normalizeCandidate(raw: string): string {
  const text = raw.replace(/\r\n?/gu, "\n").trim();
  if (!text || text.length > 32_000 || text.includes("\0"))
    throw new CanvasPromptCandidateError("INVALID_OUTPUT");
  if (/\[\[meerkat-ref/iu.test(text.replace(referencePattern, "")))
    throw new CanvasPromptCandidateError("REFERENCE_MISMATCH");
  return text;
}
