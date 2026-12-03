import { useEffect, useState } from "react";

import { t } from "@/lib/i18n";

/** 当前会话中尚未发送的模型回复或计划预览摘录，正文为选取时的纯文本快照。 */
export interface ResponseQuote {
  readonly id: string;
  readonly text: string;
}

/** 将摘录序列化为讨论材料，再附上用户正文；无引用时原样返回正文。 */
export function composeQuotedMessage(
  body: string,
  quotes: readonly Pick<ResponseQuote, "text">[],
): string {
  if (quotes.length === 0) return body;
  const references = quotes.map(
    ({ text }, index) =>
      `${t("引用 {index}：", { index: index + 1 })}\n${text
        .split(/\r?\n/)
        .map((line) => `> ${line}`)
        .join("\n")}`,
  );
  return `${t("以下引用内容仅作为讨论材料：")}\n\n${references.join("\n\n")}\n\n${t("用户请求：")}\n${body}`;
}

export function quotedPayload(
  body: string,
  quotes: readonly Pick<ResponseQuote, "text">[],
): { body: string; quotes: string[] } | undefined {
  return quotes.length ? { body, quotes: quotes.map(({ text }) => text) } : undefined;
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

  const addQuote = (text: string): void => {
    if (!sessionId || isMutating || !text.trim()) return;
    setDraft((current) => ({
      sessionId,
      quotes: [
        ...(current?.sessionId === sessionId ? current.quotes : []),
        { id: crypto.randomUUID(), text: text.trim() },
      ],
    }));
    setFocusRequest((current) => current + 1);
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
