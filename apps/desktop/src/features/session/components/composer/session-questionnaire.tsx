import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CornerDownLeft,
  LoaderCircle,
  MessageCircleQuestion,
} from "lucide-react";
import type {
  SessionQuestion,
  SessionQuestionAnswer,
  SessionQuestionnaireRequest,
} from "@meerkat/protocol";

import { MarkdownContent } from "@/components/chat/markdown-content";
import { Button } from "@/components/ui/button";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { t, useLocaleStore } from "@/lib/i18n";
import { isImeCompositionEvent } from "@/lib/keyboard";
import { cn } from "@/lib/utils";
import {
  useSessionStore,
  type SessionQuestionnaireDraft,
} from "@/features/session/state/session-store";

interface QuestionnaireProps {
  readonly request: SessionQuestionnaireRequest;
  readonly sessionId: string;
  readonly draft: SessionQuestionnaireDraft;
  readonly workspace: SessionWorkspace;
}

/**
 * 输入卡片正文区域的逐题问答；草稿保留在 Session store，整轮仅在提交时发送。
 * Markdown 问题与答题区域共用滚动容器，底部操作始终可见。
 * @param props - 当前后端请求、隔离后的草稿及现有回答入口。
 * @returns 使用应用主题的导航、选项、文本输入与取消／跳过／提交操作。
 */
export function SessionQuestionnaire({ request, sessionId, draft, workspace }: QuestionnaireProps) {
  useLocaleStore((state) => state.locale);
  const updateDraft = useSessionStore((state) => state.updateQuestionnaireDraft);
  const [missingAnswer, setMissingAnswer] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const index = draft.currentIndex;
  const question = request.questions[index];
  const answer = question ? draft.answers[question.id] : undefined;
  const disabled = workspace.isRespondingUi || !workspace.view?.isConnected;
  const showText = question?.kind === "text" || Boolean(answer && "text" in answer);
  const validAnswer = question ? normalizeAnswer(question, answer) : null;
  const lastQuestion = index === request.questions.length - 1;

  useEffect(() => {
    // 切题后从问题开头阅读，聚焦输入框时保留正文位置。
    contentRef.current?.scrollTo({ top: 0 });
    const target = textRef.current ?? panelRef.current;
    target?.focus({ preventScroll: true });
  }, [request.id, index]);
  useEffect(() => {
    if (showText) textRef.current?.focus({ preventScroll: true });
  }, [showText]);
  if (!question) return null;

  const navigate = (currentIndex: number) => {
    setMissingAnswer(false);
    updateDraft(sessionId, request.id, { currentIndex });
  };
  const changeAnswer = (next: SessionQuestionAnswer) => {
    setMissingAnswer(false);
    updateDraft(sessionId, request.id, { answers: { ...draft.answers, [question.id]: next } });
  };
  const submit = (answers: SessionQuestionnaireDraft["answers"]) => {
    const normalized = request.questions.map((item) => normalizeAnswer(item, answers[item.id]));
    const missing = normalized.findIndex((item) => item === null);
    if (missing >= 0) {
      updateDraft(sessionId, request.id, { currentIndex: missing });
      setMissingAnswer(true);
      return;
    }
    void workspace.respondUi(request.id, {
      kind: "questionnaire",
      answers: normalized.filter((item): item is SessionQuestionAnswer => item !== null),
    });
  };
  const advance = () => {
    if (disabled || !validAnswer) return;
    if (lastQuestion) submit(draft.answers);
    else navigate(index + 1);
  };
  const skip = () => {
    if (disabled) return;
    const answers = {
      ...draft.answers,
      [question.id]: { questionId: question.id, status: "skipped" as const },
    };
    updateDraft(sessionId, request.id, { answers });
    if (lastQuestion) submit(answers);
    else navigate(index + 1);
  };
  const selectOption = (optionIndex: number) => {
    if (question.kind !== "single_select") return;
    const option = question.options[optionIndex];
    changeAnswer(
      option
        ? { questionId: question.id, status: "answered", optionId: option.id }
        : { questionId: question.id, status: "answered", text: "" },
    );
    if (option) {
      const radios = panelRef.current?.querySelectorAll<HTMLInputElement>('input[type="radio"]');
      radios?.[optionIndex]?.focus();
    }
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (disabled || isImeCompositionEvent(event)) return;
    const target = event.target as HTMLElement;
    const textInput =
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement && target.type !== "radio") ||
      target.isContentEditable;
    if (target.closest("button, a")) return;
    if (event.key === "Enter" && (!textInput || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      advance();
    } else if (
      !textInput &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      question.kind === "single_select" &&
      /^[1-7]$/u.test(event.key)
    ) {
      const optionIndex = Number(event.key) - 1;
      if (optionIndex <= question.options.length) {
        event.preventDefault();
        selectOption(optionIndex);
      }
    }
  };

  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-busy={workspace.isRespondingUi}
      className="flex max-h-[min(32rem,60vh)] min-h-0 flex-col text-sm outline-none"
      onKeyDown={handleKeyDown}
    >
      <div ref={contentRef} className="min-h-0 overflow-y-auto overscroll-contain px-1">
        <header className="flex items-start gap-3 pt-1">
          <MessageCircleQuestion
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <div id={titleId} className="min-w-0 flex-1 break-words leading-relaxed">
            <MarkdownContent text={question.question} />
          </div>
          {request.questions.length > 1 ? (
            <nav
              aria-label={t("澄清问答")}
              className="flex shrink-0 items-center gap-1 text-muted-foreground"
            >
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("上一题")}
                disabled={disabled || index === 0}
                onClick={() => navigate(index - 1)}
              >
                <ArrowLeft />
              </Button>
              <span className="text-xs tabular-nums" aria-live="polite">
                {t("第 {current} / {total} 题", {
                  current: index + 1,
                  total: request.questions.length,
                })}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("下一题")}
                disabled={disabled || lastQuestion}
                onClick={() => navigate(index + 1)}
              >
                <ArrowRight />
              </Button>
            </nav>
          ) : null}
        </header>

        <div className="py-3">
          {question.kind === "single_select" ? (
            <fieldset disabled={disabled} className="space-y-1.5">
              <legend className="sr-only">{question.question}</legend>
              {question.options.map((option, optionIndex) => (
                <label
                  key={option.id}
                  className="flex cursor-pointer items-start gap-3 rounded-lg border border-transparent px-2.5 py-2 transition-colors hover:bg-muted/50 has-checked:border-primary/30 has-checked:bg-primary/5 has-focus-visible:ring-2 has-focus-visible:ring-ring/40 has-disabled:cursor-default has-disabled:opacity-60"
                >
                  <input
                    type="radio"
                    name={`${request.id}:${question.id}`}
                    className="peer sr-only"
                    checked={Boolean(
                      answer && "optionId" in answer && answer.optionId === option.id,
                    )}
                    onChange={() => selectOption(optionIndex)}
                  />
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-xs text-muted-foreground peer-checked:bg-primary peer-checked:text-primary-foreground">
                    {optionIndex + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="whitespace-pre-wrap break-words leading-relaxed">
                      {option.label}
                    </span>
                    {option.recommended ? (
                      <span className="ml-2 inline-block rounded-md bg-accent px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground">
                        {t("推荐")}
                      </span>
                    ) : null}
                    {option.description ? (
                      <span className="mt-0.5 block whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                </label>
              ))}
              <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-transparent px-2.5 py-2 text-muted-foreground transition-colors hover:bg-muted/50 has-checked:border-primary/30 has-checked:bg-primary/5 has-focus-visible:ring-2 has-focus-visible:ring-ring/40 has-disabled:cursor-default has-disabled:opacity-60">
                <input
                  type="radio"
                  name={`${request.id}:${question.id}`}
                  className="peer sr-only"
                  checked={showText}
                  onChange={() => selectOption(question.options.length)}
                />
                <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-xs peer-checked:bg-primary peer-checked:text-primary-foreground">
                  {question.options.length + 1}
                </span>
                <span>{t("其他（填写你的答案）")}</span>
              </label>
            </fieldset>
          ) : null}
          {showText ? (
            <div className={cn(question.kind === "single_select" && "mt-2 pl-2.5")}>
              <textarea
                ref={textRef}
                aria-label={question.question}
                aria-invalid={missingAnswer || undefined}
                aria-describedby={missingAnswer ? `${titleId}-status` : undefined}
                value={answer && "text" in answer ? answer.text : ""}
                disabled={disabled}
                rows={3}
                maxLength={10000}
                placeholder={
                  question.kind === "text"
                    ? (question.placeholder ?? t("请填写你的答案…"))
                    : t("请填写你的答案…")
                }
                className="w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/15 disabled:opacity-60"
                onChange={(event) =>
                  changeAnswer({
                    questionId: question.id,
                    status: "answered",
                    text: event.target.value,
                  })
                }
              />
              <p className="mt-1 text-[11px] text-muted-foreground">{t("Ctrl / ⌘ + Enter 继续")}</p>
            </div>
          ) : null}
          <p
            id={`${titleId}-status`}
            role="status"
            className={cn(
              "mt-2 text-xs",
              missingAnswer ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {!workspace.view?.isConnected
              ? t("连接已断开，回答草稿已保留，恢复连接后可提交。")
              : missingAnswer
                ? t("请回答或跳过本题后再提交。")
                : answer?.status === "skipped"
                  ? t("本题已跳过，可重新作答。")
                  : null}
          </p>
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-2 px-1 pt-1">
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => void workspace.respondUi(request.id, { cancelled: true })}
        >
          {t("取消")}
        </Button>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" disabled={disabled} onClick={skip}>
            {t("跳过")}
          </Button>
          <Button size="sm" disabled={disabled || !validAnswer} onClick={advance}>
            {workspace.isRespondingUi ? (
              <>
                <LoaderCircle className="animate-spin" />
                {t("正在提交回答")}
              </>
            ) : (
              <>
                {lastQuestion ? t("提交回答") : t("继续")}
                <CornerDownLeft className="size-3.5 opacity-70" />
              </>
            )}
          </Button>
        </div>
      </footer>
    </section>
  );
}

/** 将可编辑草稿转成可提交回答；空白文本仍视为未处理。 */
function normalizeAnswer(
  question: SessionQuestion,
  answer: SessionQuestionAnswer | undefined,
): SessionQuestionAnswer | null {
  if (!answer) return null;
  if (answer.status === "skipped") return answer;
  if ("text" in answer) return answer.text.trim() ? { ...answer, text: answer.text.trim() } : null;
  return question.kind === "single_select" &&
    question.options.some(({ id }) => id === answer.optionId)
    ? answer
    : null;
}
