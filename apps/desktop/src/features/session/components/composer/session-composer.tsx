import { useEffect, useRef } from "react";
import { hasSessionInputContent } from "@meerkat/protocol";
import { ArrowUp, ClipboardList, Image, ListPlus, LoaderCircle, Square, X } from "lucide-react";

import type { ImageCreation } from "@/features/image-generation/hooks/use-image-creation";
import { ComposerImageNotice, ComposerImageSettings } from "./composer-image-controls";
import { ComposerQueuedMessages } from "./composer-queued-messages";
import { ComposerWorkspaceInfo } from "./composer-workspace-info";
import { ComposerAddMenu } from "@/features/session/components/composer/composer-add-menu";
import {
  ComposerControls,
  ComposerModelSelector,
} from "@/features/session/components/composer/composer-controls";
import { DraftQuotes } from "@/features/session/components/composer/draft-quotes";
import {
  FileMentionMenu,
  useFileMention,
} from "@/features/session/components/composer/file-mention-menu";
import { ComposerAttachments } from "./composer-attachments";
import {
  SlashCommandMenu,
  useSlashCommand,
} from "@/features/session/components/composer/slash-command-menu";
import {
  ExtensionDialog,
  ExtensionWidgets,
  isDialogRequest,
} from "@/features/session/components/composer/session-extension-ui";
import { SessionQuestionnaire } from "@/features/session/components/composer/session-questionnaire";
import { SessionTodoList } from "@/features/session/components/planning/session-todo-list";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { t, useLocaleStore } from "@/lib/i18n";
import { isImeCompositionEvent } from "@/lib/keyboard";

/**
 * 普通会话共用输入框与对话模型；问答在正文区域作答并保留消息草稿，图片用途独立提交冻结参数。
 */
export function SessionComposer({
  workspace,
  creation,
}: {
  readonly workspace: SessionWorkspace;
  readonly creation: ImageCreation;
}) {
  useLocaleStore((state) => state.locale);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastQuoteFocusRequest = useRef(workspace.quoteFocusRequest);
  const pendingUi = workspace.view?.pendingUiRequest;
  const questionnaire =
    pendingUi?.method === "questionnaire" &&
    workspace.selectedSessionId &&
    workspace.view?.questionnaireDraft
      ? {
          request: pendingUi,
          sessionId: workspace.selectedSessionId,
          draft: workspace.view.questionnaireDraft,
        }
      : null;
  useEffect(() => {
    if (workspace.quoteFocusRequest === lastQuoteFocusRequest.current) return;
    lastQuoteFocusRequest.current = workspace.quoteFocusRequest;
    textareaRef.current?.focus();
  }, [workspace.quoteFocusRequest]);
  useEffect(() => {
    textareaRef.current?.focus();
  }, [creation.focusRequest, questionnaire?.request.id]);
  const isActive = workspace.view?.isActive ?? false;
  const imageMode = creation.imageMode;
  const submissionLocked = creation.isSubmitting || Boolean(creation.uncertain);
  const hasSendableInput = hasSessionInputContent({
    body: workspace.draft,
    quotes: workspace.quotes,
    attachmentCount: workspace.attachments.length,
  });
  const canSend =
    !questionnaire &&
    (imageMode
      ? creation.canSubmit
      : Boolean(
          hasSendableInput &&
          !workspace.isMutating &&
          !workspace.isSendingDraft &&
          !workspace.isUploadingAttachments &&
          !submissionLocked &&
          workspace.modelSelection &&
          workspace.agentId,
        ));
  const controlDisabled = isActive || workspace.isMutating || submissionLocked;
  const dialog = pendingUi && isDialogRequest(pendingUi) ? pendingUi : null;
  const widgets = Object.values(workspace.view?.extensionWidgets ?? {});
  const statuses = Object.entries(workspace.view?.extensionStatuses ?? {});
  const hasMessages = (workspace.view?.entries.length ?? 0) > 0;
  const slashCommand = useSlashCommand({
    projectId: workspace.projectId,
    worktreePath: workspace.worktreePath,
    draft: workspace.draft,
    canCompact: !isActive && workspace.selectedSessionId !== null && hasMessages,
    disabled: controlDisabled || imageMode,
    textareaRef,
    onDraftChange: workspace.setDraft,
    onNewSession: () => workspace.newSession(workspace.projectId),
    onCompact: () => void workspace.compact(),
    onPlan: () => void workspace.changeMode("plan"),
  });

  const fileMention = useFileMention({
    projectId: workspace.projectId,
    worktreePath: workspace.worktreePath,
    draft: workspace.draft,
    disabled: workspace.isMutating || submissionLocked || imageMode,
    textareaRef,
    onDraftChange: workspace.setDraft,
  });

  const submit = () => {
    if (!canSend) return;
    if (imageMode) void creation.submit();
    else if (!slashCommand.executeInternal()) void workspace.submit();
  };
  const uploadImages = (files: readonly File[]) => {
    if (imageMode) void creation.uploadSource(files);
    else if (!submissionLocked) void workspace.addAttachments(files);
  };

  return (
    <div className="shrink-0 bg-background px-4 pb-4 pt-2">
      {dialog ? <ExtensionDialog request={dialog} workspace={workspace} /> : null}

      <div className="mx-auto max-w-3xl">
        <ExtensionWidgets
          widgets={widgets.filter(({ placement }) => placement === "aboveEditor")}
        />

        <ComposerQueuedMessages
          key={`queue:${workspace.selectedSessionId ?? "new-session"}`}
          queue={workspace.view}
          onDelete={workspace.deleteQueuedMessage}
        />

        {/* Prompt Input 组合消费原有草稿与动作，问卷和任务保留独立插槽。 */}
        <InputGroup className="h-auto flex-col items-stretch rounded-2xl border-border/80 bg-card p-3 shadow-xs transition-all focus-within:border-ring/40 focus-within:ring-2 focus-within:ring-ring/15 has-disabled:bg-card has-disabled:opacity-100 dark:bg-card dark:has-disabled:bg-card has-[[data-slot=input-group-control]:focus-visible]:ring-2 has-[[data-slot=input-group-control]:focus-visible]:ring-ring/15">
          <SessionTodoList
            key={workspace.selectedSessionId ?? "new-session"}
            view={workspace.view}
            isStopping={workspace.isStopping}
          />
          {questionnaire ? (
            <SessionQuestionnaire
              key={`${questionnaire.sessionId}:${questionnaire.request.id}`}
              request={questionnaire.request}
              sessionId={questionnaire.sessionId}
              draft={questionnaire.draft}
              workspace={workspace}
            />
          ) : (
            <>
              {!imageMode && slashCommand.isOpen ? (
                <SlashCommandMenu
                  commands={slashCommand.commands}
                  activeIndex={slashCommand.activeIndex}
                  onActiveIndexChange={slashCommand.highlight}
                  onSelect={slashCommand.select}
                />
              ) : !imageMode && fileMention.isOpen ? (
                <FileMentionMenu
                  files={fileMention.files}
                  status={fileMention.status}
                  activeIndex={fileMention.activeIndex}
                  onActiveIndexChange={fileMention.highlight}
                  onSelect={fileMention.select}
                />
              ) : null}

              {!imageMode ? (
                <>
                  <DraftQuotes workspace={workspace} />
                  <ComposerAttachments workspace={workspace} />
                </>
              ) : (
                <ComposerImageSettings creation={creation} workspace={workspace} />
              )}
              <ComposerImageNotice creation={creation} workspace={workspace} />

              {/* 自然行高避免 WebKit 从第二行起将光标拉伸到额外行距。 */}
              <InputGroupTextarea
                ref={textareaRef}
                value={workspace.draft}
                disabled={submissionLocked}
                rows={3}
                className="field-sizing-fixed min-h-18 max-h-64 w-full resize-none border-0 bg-transparent p-0 text-sm leading-[normal] placeholder:text-muted-foreground/60 outline-none select-text"
                placeholder={
                  imageMode
                    ? t(
                        creation.sourceId
                          ? "描述要对选中图片做的修改"
                          : "描述画面、主体、构图和细节",
                      )
                    : isActive
                      ? "发送引导或后续消息..."
                      : workspace.mode === "plan"
                        ? t("描述需求或补充方案意见...")
                        : hasMessages
                          ? "提出后续修改要求"
                          : "输入消息..."
                }
                aria-label="输入消息"
                aria-autocomplete="list"
                aria-controls={
                  slashCommand.isOpen
                    ? slashCommand.menuId
                    : fileMention.isOpen
                      ? fileMention.menuId
                      : undefined
                }
                aria-expanded={slashCommand.isOpen || fileMention.isOpen}
                aria-activedescendant={
                  slashCommand.isOpen ? slashCommand.activeOptionId : fileMention.activeOptionId
                }
                onChange={(event) => {
                  const textarea = event.currentTarget;
                  workspace.setDraft(textarea.value);
                  slashCommand.update(textarea);
                  fileMention.update(textarea.value, textarea.selectionStart);
                }}
                onSelect={(event) => {
                  const textarea = event.currentTarget;
                  slashCommand.update(textarea);
                  fileMention.update(textarea.value, textarea.selectionStart);
                }}
                onBlur={() => {
                  slashCommand.close();
                  fileMention.close();
                }}
                onPaste={(event) => {
                  const images = Array.from(event.clipboardData.files).filter(({ type }) =>
                    ["image/png", "image/jpeg", "image/webp"].includes(type),
                  );
                  if (images.length === 0) return;

                  event.preventDefault();
                  uploadImages(images);
                }}
                onKeyDown={(event) => {
                  if (isImeCompositionEvent(event)) return;
                  if (!imageMode && slashCommand.handleKeyDown(event)) return;
                  if (!imageMode && fileMention.handleKeyDown(event)) return;
                  if (event.key !== "Enter" || event.shiftKey) return;
                  event.preventDefault();
                  if (!canSend) return;
                  if (isActive && !imageMode) void workspace.queueMessage("follow-up");
                  else submit();
                }}
              />
            </>
          )}

          <InputGroupAddon
            align="block-end"
            className="mt-2 flex-wrap justify-between border-t border-border/40 px-0 pt-2.5 pb-0"
          >
            {/* 左侧：添加菜单、权限模式、智能体选择 */}
            <div className="flex items-center gap-2">
              <ComposerAddMenu
                commands={slashCommand.availableCommands}
                status={slashCommand.status}
                disabled={workspace.isMutating || submissionLocked || Boolean(questionnaire)}
                commandsDisabled={controlDisabled}
                imageMode={imageMode}
                imageDisabledReason={creation.modeDisabledReason}
                uploadDisabled={
                  imageMode
                    ? controlDisabled || !creation.canUseReference
                    : workspace.isUploadingAttachments
                }
                onToggleImage={creation.toggleMode}
                onOpen={() => {
                  fileMention.close();
                  slashCommand.close();
                }}
                onUploadImage={() => fileInputRef.current?.click()}
                onSelect={(command) => slashCommand.select(command, true)}
              />
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple={!imageMode}
                className="sr-only"
                tabIndex={-1}
                aria-label={t("上传图片")}
                disabled={
                  workspace.isMutating ||
                  submissionLocked ||
                  (imageMode ? controlDisabled : workspace.isUploadingAttachments)
                }
                onChange={(event) => {
                  uploadImages([...(event.target.files ?? [])]);
                  event.target.value = "";
                }}
              />

              {imageMode ? (
                <button
                  type="button"
                  aria-label={t("退出图片模式")}
                  title={t("退出图片模式")}
                  disabled={controlDisabled}
                  onClick={creation.toggleMode}
                  className="flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2.5 text-xs text-foreground disabled:opacity-50"
                >
                  <Image className="size-3.5" />
                  {t("图片")}
                  <X className="size-3" />
                </button>
              ) : (
                <ComposerControls
                  permissionMode={workspace.permissionMode}
                  onPermissionModeChange={workspace.setPermissionMode}
                  permissionDisabled={workspace.isMutating || submissionLocked}
                  agents={workspace.agents}
                  selectedAgentId={workspace.agentId}
                  onAgentChange={workspace.setAgentId}
                  agentDisabled={controlDisabled}
                />
              )}
              {workspace.mode === "plan" ? (
                <button
                  type="button"
                  title={t("退出计划模式")}
                  aria-label={t("退出计划模式")}
                  disabled={
                    controlDisabled ||
                    Boolean(workspace.selectedSessionId && !workspace.view?.isConnected)
                  }
                  onClick={() => void workspace.changeMode("normal")}
                  className="flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-muted/20 px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50"
                >
                  <ClipboardList className="size-3.5" />
                  {t("计划模式")}
                  <X className="size-3" />
                </button>
              ) : null}
            </div>

            {/* 右侧：模型选择、发送/停止按钮 */}
            <div className="ml-auto flex min-w-0 items-center gap-2">
              <ComposerModelSelector
                {...(imageMode ? { label: t("对话模型") } : {})}
                availableModels={workspace.availableModels}
                modelSelection={workspace.modelSelection}
                onModelChange={(selection) => void workspace.changeModel(selection)}
                thinkingLevel={workspace.thinkingLevel}
                thinkingLevels={workspace.thinkingLevels}
                onThinkingChange={(level) => void workspace.changeThinking(level)}
                disabled={controlDisabled}
              />

              {isActive && imageMode ? (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={workspace.isStopping}
                  title={t("停止生成")}
                  aria-label={t("停止生成")}
                  onClick={() => void workspace.stop()}
                >
                  <Square className="fill-destructive text-destructive" />
                </Button>
              ) : isActive ? (
                <ActiveButtons workspace={workspace} canSend={canSend} />
              ) : (
                <InputGroupButton
                  type="button"
                  size="icon-sm"
                  variant="default"
                  title={t(
                    workspace.isUploadingAttachments
                      ? "正在上传图片"
                      : workspace.isSendingDraft
                        ? "正在发送"
                        : "发送",
                  )}
                  aria-label={t("发送")}
                  disabled={!canSend}
                  onClick={submit}
                  className="ml-auto rounded-full"
                >
                  {creation.isSubmitting ||
                  (!imageMode && (workspace.isSendingDraft || workspace.isUploadingAttachments)) ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <ArrowUp className="size-4 stroke-[2.5]" />
                  )}
                </InputGroupButton>
              )}
            </div>
          </InputGroupAddon>
        </InputGroup>

        <ComposerWorkspaceInfo workspace={workspace} disabled={controlDisabled} />

        <ExtensionWidgets
          widgets={widgets.filter(({ placement }) => placement === "belowEditor")}
        />

        {statuses.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            {statuses.map(([key, text]) => (
              <span key={key}>{text}</span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ActiveButtons({
  workspace,
  canSend,
}: {
  readonly workspace: SessionWorkspace;
  readonly canSend: boolean;
}) {
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-xs"
        title="加入后续队列"
        aria-label="加入后续队列"
        disabled={!canSend}
        onClick={() => void workspace.queueMessage("follow-up")}
      >
        <ListPlus className="size-3.5" />
      </Button>
      <button
        type="button"
        title={workspace.isStopping ? t("正在停止生成") : t("停止生成")}
        aria-label={workspace.isStopping ? t("正在停止生成") : t("停止生成")}
        disabled={workspace.isStopping}
        onClick={() => void workspace.stop()}
        className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-destructive/10 text-destructive ring-1 ring-inset ring-destructive/25 transition-colors hover:bg-destructive/20 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {workspace.isStopping ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : (
          <Square className="size-3 fill-current" />
        )}
      </button>
    </div>
  );
}
