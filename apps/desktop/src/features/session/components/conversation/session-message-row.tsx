import { useState } from "react";
import { AlertCircle, Check, Copy, LoaderCircle, Pencil, RotateCcw, X } from "lucide-react";
import {
  hasSessionInputContent,
  type ImageRequest,
  type PiAgentMessage,
  type QuotedReferenceEntry,
  type QuotedUserMessage,
  type ResponseFileChangesData,
} from "@meerkat/protocol";
import { MarkdownContent } from "@/components/chat/markdown-content";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ThinkingSummary } from "./collapsible-tool-view";
import { CollapsibleUserContent } from "./collapsible-user-content";
import {
  UserContent,
  UserImages,
  userMessageHasImages,
  userMessageText,
} from "@/features/image-generation/components/message-images";
import { isImeCompositionEvent } from "@/lib/keyboard";
import { t } from "@/lib/i18n";
import type { ResponseGroup } from "@/features/session/state/session-continuation";
import { ResponseFileChanges } from "@/features/project/components/response-file-changes";
import { UserQuoteReferences } from "./user-quote-references";

/** Shows the active assistant response as three animated dots. */
export function AssistantGeneratingDots() {
  return (
    <span className="assistant-generating-dots" role="status" aria-label="正在生成中">
      <span />
      <span />
      <span />
    </span>
  );
}

/** 在回复结束后展示状态、文件变更和整组复制入口；生成过程中隐藏。 */
export function ResponseGroupFooter({
  group,
  isActive,
  showFileChanges,
  showCopy,
  disabled,
  onContinue,
  onCopy,
  onOpenFileChanges,
}: {
  readonly group: ResponseGroup;
  readonly isActive: boolean;
  readonly showFileChanges: boolean;
  readonly showCopy: boolean;
  readonly disabled: boolean;
  readonly onContinue: (entryId: string) => Promise<void>;
  readonly onCopy: (rootEntryId: string) => Promise<void>;
  readonly onOpenFileChanges: (changes: ResponseFileChangesData, path: string | null) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  // 运行中的动画由消息列表统一渲染，避免与流式正文或工具记录重复显示。
  if (isActive) return null;
  const last = group.items.findLast(({ message }) => message.role === "assistant")?.message;
  const error =
    last?.role === "assistant" && last.stopReason === "error" ? last.errorMessage : null;
  return (
    <div className="mb-4 min-w-0" data-response-group-id={group.id}>
      <div className="min-w-0">
        {group.stopped ? (
          <div className="text-xs text-muted-foreground">已停止</div>
        ) : group.interrupted ? (
          <div className="text-xs text-muted-foreground">续写已中断</div>
        ) : error ? (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-destructive text-xs">
            <AlertCircle className="size-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}
        {group.continueEntryId && !group.stopped ? (
          <button
            type="button"
            disabled={disabled}
            className="mt-2 rounded-md border px-3 py-1 text-xs hover:bg-muted disabled:opacity-50"
            onClick={() => {
              if (group.continueEntryId) void onContinue(group.continueEntryId);
            }}
          >
            继续
          </button>
        ) : null}
      </div>
      {showFileChanges
        ? group.fileChanges.map((changes) => (
            <ResponseFileChanges
              key={`${changes.version}:${changes.targetEntryId}:${changes.files.length}`}
              changes={changes}
              onOpenSidebar={onOpenFileChanges}
            />
          ))
        : null}
      {showCopy ? (
        <MessageFooter className="mt-3 px-0">
          <TooltipProvider delay={300}>
            <Tooltip>
              <TooltipTrigger
                render={<Button variant="ghost" size="icon-xs" />}
                type="button"
                title={t(copied ? "已复制回复" : "复制回复")}
                aria-label={t(copied ? "已复制回复" : "复制回复")}
                disabled={copying}
                className="flex size-7 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-muted/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                onClick={() => {
                  setCopying(true);
                  void onCopy(group.id)
                    .then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1800);
                    })
                    .catch(() => undefined)
                    .finally(() => setCopying(false));
                }}
              >
                {copying ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : copied ? (
                  <Check className="size-3.5 text-primary" />
                ) : (
                  <Copy className="size-3.5" />
                )}
              </TooltipTrigger>
              <TooltipContent>{t(copied ? "已复制回复" : "复制回复")}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </MessageFooter>
      ) : null}
    </div>
  );
}

/** 展示 Pi 消息或单个可见内容片段；用户正文支持折叠及布局通知，编辑始终保留完整内容。 */
export function MessageRow({
  entryId,
  message,
  streaming = false,
  entering = false,
  pending = false,
  grouped = false,
  isEditable = false,
  isEditing = false,
  imageRequest,
  editDraft = "",
  editQuotes = [],
  quotedMessage,
  isMutating = false,
  sendError,
  onRetry,
  retryDisabled = false,
  onUserMessageToggle,
  onUserMessageResize,
  onFileLinkClick,
  onStartEditing = () => undefined,
  onEditDraftChange = () => undefined,
  onEditQuotesChange = () => undefined,
  onCancelEditing = () => undefined,
  onSubmitEditing = () => undefined,
}: {
  readonly entryId?: string;
  readonly message: PiAgentMessage;
  readonly streaming?: boolean;
  readonly entering?: boolean;
  /** 本地发送记录的图片可能仍在上传暂存区。 */
  readonly pending?: boolean;
  readonly grouped?: boolean;
  readonly isEditable?: boolean;
  readonly isEditing?: boolean;
  /** 原图片消息的冻结选择；编辑仅修改描述，重新发送仍是图片请求。 */
  readonly imageRequest?: ImageRequest;
  readonly editDraft?: string;
  readonly editQuotes?: readonly QuotedReferenceEntry[];
  readonly quotedMessage?: QuotedUserMessage;
  readonly isMutating?: boolean;
  /** 后端受理失败时保留原消息，在正文旁展示错误和重发操作。 */
  readonly sendError?: string;
  readonly onRetry?: () => void;
  readonly retryDisabled?: boolean;
  /** 在用户正文切换前报告容器与目标状态，供列表维护阅读位置。 */
  readonly onUserMessageToggle?: (element: HTMLElement, expanded: boolean) => void;
  /** 在用户正文布局变化后通知列表刷新位置状态。 */
  readonly onUserMessageResize?: () => void;
  /** Opens assistant Markdown file destinations; true suppresses the browser navigation. */
  readonly onFileLinkClick?: (target: string) => boolean;
  readonly onStartEditing?: (
    entryId: string,
    content: string,
    quotes: readonly QuotedReferenceEntry[],
    hasImages?: boolean,
  ) => void;
  readonly onEditDraftChange?: (content: string) => void;
  readonly onEditQuotesChange?: (quotes: readonly QuotedReferenceEntry[]) => void;
  readonly onCancelEditing?: () => void;
  readonly onSubmitEditing?: () => void;
}) {
  if (message.role === "user") {
    const content = quotedMessage?.body ?? userMessageText(message.content);
    const hasImages = userMessageHasImages(message.content);
    const canSubmitEdit = imageRequest
      ? editDraft.trim().length > 0
      : hasSessionInputContent({
          body: editDraft,
          quotes: editQuotes,
          attachmentCount: hasImages ? 1 : 0,
        });
    return (
      <Message
        align="end"
        className={`group mb-7 ${entering ? "message-send-enter" : ""}`}
        data-turn-message-id={entryId}
      >
        <MessageContent className="w-auto max-w-[78%] items-end gap-1.5">
          {isEditing ? (
            <div className="w-[min(36rem,70vw)] rounded-xl border bg-background p-2 shadow-sm">
              {imageRequest ? (
                <p className="mb-2 rounded-md bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
                  {t("图片请求")} · {imageRequest.modelId} · {imageRequest.count} ·{" "}
                  {imageRequest.aspectRatio ?? t("默认")}
                  <span className="block">{t("重新发送将保留原图片参数和来源。")}</span>
                </p>
              ) : null}
              {/* 自然行高避免 WebKit 从第二行起将光标拉伸到额外行距。 */}
              <textarea
                autoFocus
                rows={3}
                value={editDraft}
                disabled={isMutating}
                aria-label={t("编辑消息内容")}
                className="max-h-48 min-h-20 w-full resize-none bg-transparent px-1 py-1 text-sm leading-[normal] outline-none select-text disabled:opacity-60"
                onChange={(event) => onEditDraftChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    onCancelEditing();
                  } else if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !isImeCompositionEvent(event)
                  ) {
                    event.preventDefault();
                    if (canSubmitEdit && !isMutating) onSubmitEditing();
                  }
                }}
              />
              <UserQuoteReferences
                quotes={editQuotes}
                disabled={isMutating}
                onRemove={(index) => onEditQuotesChange(editQuotes.filter((_, i) => i !== index))}
              />
              <UserImages content={message.content} />
              <div className="mt-2 flex justify-end gap-2 border-t pt-2">
                <button
                  type="button"
                  disabled={isMutating}
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                  onClick={onCancelEditing}
                >
                  <X className="size-3.5" />
                  {t("取消")}
                </button>
                <button
                  type="button"
                  disabled={!canSubmitEdit || isMutating}
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2 text-xs text-primary-foreground hover:bg-primary/80 disabled:pointer-events-none disabled:opacity-50"
                  onClick={onSubmitEditing}
                >
                  {isMutating ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <Check className="size-3.5" />
                  )}
                  {t("重新发送")}
                </button>
              </div>
            </div>
          ) : (
            <Bubble align="end" variant="muted" className="max-w-full">
              <BubbleContent className="rounded-2xl border-border/60 bg-surface-subtle px-4 py-2.5 leading-6 whitespace-pre-wrap text-foreground">
                {!quotedMessage || quotedMessage.body.trim() ? (
                  <CollapsibleUserContent
                    collapsible={Boolean(content.trim())}
                    {...(onUserMessageToggle ? { onToggle: onUserMessageToggle } : {})}
                    {...(onUserMessageResize ? { onResize: onUserMessageResize } : {})}
                  >
                    {quotedMessage ? (
                      quotedMessage.body
                    ) : (
                      <UserContent content={message.content} pending={pending} />
                    )}
                  </CollapsibleUserContent>
                ) : null}
                {quotedMessage ? (
                  <>
                    <UserQuoteReferences
                      quotes={quotedMessage.quotes}
                      standalone={!quotedMessage.body.trim()}
                      defaultExpanded={!quotedMessage.body.trim()}
                    />
                    <UserImages content={message.content} pending={pending} />
                  </>
                ) : null}
              </BubbleContent>
            </Bubble>
          )}
          {sendError ? (
            <div className="flex max-w-full items-start justify-end gap-2 text-xs text-destructive">
              <span className="flex min-w-0 items-start gap-1" role="alert">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                <span className="break-words">
                  {t("发送失败")}：{sendError}
                </span>
              </span>
              <button
                type="button"
                disabled={retryDisabled}
                className="inline-flex shrink-0 items-center gap-1 rounded px-1 hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={onRetry}
              >
                <RotateCcw className="size-3.5" />
                {t("重新发送")}
              </button>
            </div>
          ) : null}
          {isEditable && !isEditing && entryId ? (
            <button
              type="button"
              title={t("编辑消息")}
              aria-label={t("编辑最后一条消息")}
              className="flex size-6 items-center justify-center rounded text-muted-foreground/70 opacity-0 transition-opacity hover:bg-muted/60 hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
              onClick={() =>
                onStartEditing(entryId, content, quotedMessage?.quotes ?? [], hasImages)
              }
            >
              <Pencil className="size-3.5" />
            </button>
          ) : null}
        </MessageContent>
      </Message>
    );
  }

  if (message.role === "assistant") {
    const content = message.content;
    return (
      <Message
        className="group relative mb-2 min-w-0"
        {...(!streaming && entryId ? { "data-response-quote-message": entryId } : {})}
      >
        <MessageContent className="gap-1.5 text-sm leading-6 text-foreground">
          {content.map((block, index) => {
            if (block.type === "text") {
              return (
                <div key={index} {...(!streaming ? { "data-response-quote-text": true } : {})}>
                  <MarkdownContent
                    text={block.text}
                    streaming={streaming}
                    {...(onFileLinkClick ? { onFileLinkClick } : {})}
                  />
                </div>
              );
            }
            if (block.type === "thinking") {
              if (!block.thinking.trim()) return null;
              return (
                <ThinkingSummary
                  key={index}
                  text={block.thinking}
                  active={streaming && index === content.length - 1}
                />
              );
            }
            return null;
          })}

          {!grouped && message.stopReason === "error" && message.errorMessage ? (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-destructive text-xs">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <span>{message.errorMessage}</span>
            </div>
          ) : null}
        </MessageContent>
      </Message>
    );
  }

  if (message.role === "toolResult") {
    return null; // Tool results are rendered by message-scoped conversation tool rows.
  }

  if (message.role === "custom") {
    if (!message.display) return null;
    return (
      <div className="mb-4 rounded-lg border px-3 py-2 text-xs text-muted-foreground">
        {typeof message.content === "string"
          ? message.content
          : message.content
              .map((block) => (block.type === "text" ? block.text : "[image]"))
              .join("\n")}
      </div>
    );
  }

  return null;
}
