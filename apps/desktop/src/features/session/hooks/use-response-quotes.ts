import { useEffect, useState } from "react";
import {
  normalizeQuotedReference,
  type QuotedReferenceEntry,
  type QuotedUserMessage,
} from "@meerkat/protocol";

import { t } from "@/lib/i18n";

/** 当前会话中尚未发送的模型回复或计划预览摘录，正文为选取时的纯文本快照，可附带内联批注。 */
export interface ResponseQuote {
  readonly id: string;
  readonly text: string;
  readonly comment?: string;
}

/** 新增引用时的附加选项；内联批注默认不抢占底部输入框焦点，便于连续标注。 */
export interface AddQuoteOptions {
  readonly comment?: string;
  readonly focusComposer?: boolean;
}

/** 将摘录与可选批注序列化为讨论材料，再附上用户正文；无引用时原样返回正文。 */
export function composeQuotedMessage(
  body: string,
  quotes: readonly QuotedReferenceEntry[],
): string {
  if (quotes.length === 0) return body;
  const references = quotes.map((entry, index) => {
    const { text, comment } = normalizeQuotedReference(entry);
    const quotedBlock = `${t("引用 {index}：", { index: index + 1 })}\n${text
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join("\n")}`;
    return comment
      ? `${quotedBlock}\n${t("批注 {index}：", { index: index + 1 })}\n${comment}`
      : quotedBlock;
  });
  const trimmedBody = body.trim();
  const material = `${t("以下引用内容仅作为讨论材料：")}\n\n${references.join("\n\n")}`;
  return trimmedBody ? `${material}\n\n${t("用户请求：")}\n${trimmedBody}` : material;
}

/** 生成与共享协议一致的引用元数据载荷；纯引用保持字符串形式以兼容既有格式。 */
export function quotedPayload(
  body: string,
  quotes: readonly QuotedReferenceEntry[],
): QuotedUserMessage | undefined {
  if (!quotes.length) return undefined;
  return {
    body: body.trim(),
    quotes: quotes.map((entry) => {
      const { text, comment } = normalizeQuotedReference(entry);
      return comment ? { text, comment } : text;
    }),
  };
}

/** 管理指定会话的未发送引用与输入框聚焦请求；提交后由消息记录持有引用。 */
export function useResponseQuotes(sessionId: string | null, isMutating: boolean) {
  const [draft, setDraft] = useState<{
    readonly sessionId: string | null;
    readonly quotes: readonly ResponseQuote[];
  } | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const quotes = draft?.sessionId === sessionId ? draft.quotes : [];

  useEffect(() => {
    setDraft(null);
  }, [sessionId]);

  const addQuote = (text: string, options?: AddQuoteOptions): void => {
    if (!sessionId || isMutating || !text.trim()) return;
    const comment = options?.comment?.trim();
    const nextQuote: ResponseQuote = comment
      ? { id: crypto.randomUUID(), text: text.trim(), comment }
      : { id: crypto.randomUUID(), text: text.trim() };
    setDraft((current) => ({
      sessionId,
      quotes: [...(current?.sessionId === sessionId ? current.quotes : []), nextQuote],
    }));
    if (options?.focusComposer ?? !comment) {
      setFocusRequest((current) => current + 1);
    }
  };

  const removeQuote = (id: string): void => {
    setDraft((current) =>
      current?.sessionId === sessionId
        ? { ...current, quotes: current.quotes.filter((quote) => quote.id !== id) }
        : current,
    );
  };

  return {
    quotes,
    focusRequest,
    addQuote,
    removeQuote,
    clearQuotes: () => setDraft(null),
  };
}
