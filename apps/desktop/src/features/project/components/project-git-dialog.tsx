import { Dialog } from "@base-ui/react/dialog";
import {
  AlertCircle,
  CloudUpload,
  GitBranch,
  GitCommitHorizontal,
  LoaderCircle,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { GenerateCommitMessageResponse, ProjectChanges } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import {
  commitProjectChanges,
  generateCommitMessage,
  pushProjectChanges,
} from "@/features/project/api/projects";
import { t, useLocaleStore } from "@/lib/i18n";

interface ProjectGitDialogProps {
  readonly projectId: string;
  readonly worktreePath: string | null;
  readonly changes: ProjectChanges;
  readonly isOpen: boolean;
  readonly isRunning: boolean;
  readonly onClose: () => void;
  readonly onChanges: (changes: ProjectChanges) => void;
}

type GitMutation = "commit" | "commit-push" | "push";

/** Runs bounded commit and push actions for the project shown in the review sidebar. */
export function ProjectGitDialog({
  projectId,
  worktreePath,
  changes,
  isOpen,
  isRunning,
  onClose,
  onChanges,
}: ProjectGitDialogProps) {
  useLocaleStore((state) => state.locale);
  const [message, setMessage] = useState("");
  const [includeUnstaged, setIncludeUnstaged] = useState(true);
  const [remote, setRemote] = useState("");
  const [mutation, setMutation] = useState<GitMutation | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mutationRef = useRef<GitMutation | null>(null);
  const generatingRef = useRef(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    const justOpened = isOpen && !wasOpen.current;
    wasOpen.current = isOpen;
    if (!justOpened) return;
    setMessage("");
    setIncludeUnstaged(true);
    setRemote(changes.upstreamRemote ?? changes.remotes[0] ?? "");
    setError(null);
  }, [changes.branch, changes.remotes, changes.upstreamRemote, isOpen, projectId]);

  const hasConflicts = changes.files.some(({ kind }) => kind === "conflicted");
  const commitFileCount = changes.files.filter((file) => includeUnstaged || file.staged).length;
  const hasUpstream = Boolean(changes.upstream && changes.upstreamRemote);
  const hasPushDestination = hasUpstream || remote.length > 0;
  const isBusy = mutation !== null || isGenerating;
  const canCommit = !isRunning && !hasConflicts && commitFileCount > 0;
  const canPush = !isRunning && changes.hasHead && Boolean(changes.branch) && hasPushDestination;
  const canCommitAndPush = canCommit && Boolean(changes.branch) && hasPushDestination;

  const generateMessage = async (): Promise<string | null> => {
    try {
      const result = await generateCommitMessage(
        projectId,
        includeUnstaged,
        undefined,
        worktreePath,
      );
      if (result.message === null) {
        setError(commitMessageGenerationFailureMessage(result));
        return null;
      }
      setMessage(result.message);
      return result.message;
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
      return null;
    }
  };

  const handleGenerate = async (): Promise<void> => {
    if (!canCommit || mutationRef.current || generatingRef.current) return;
    generatingRef.current = true;
    setIsGenerating(true);
    setError(null);
    try {
      await generateMessage();
    } finally {
      generatingRef.current = false;
      setIsGenerating(false);
    }
  };

  const handleCommit = async (pushAfterCommit: boolean): Promise<void> => {
    const operation: GitMutation = pushAfterCommit ? "commit-push" : "commit";
    if (
      mutationRef.current ||
      generatingRef.current ||
      !canCommit ||
      (pushAfterCommit && !canCommitAndPush)
    ) {
      return;
    }
    mutationRef.current = operation;
    setMutation(operation);
    setError(null);
    let committed = false;
    try {
      let commitMessage = message.trim();
      if (!commitMessage) {
        setIsGenerating(true);
        commitMessage = (await generateMessage())?.trim() ?? "";
        setIsGenerating(false);
      }
      if (!commitMessage) return;

      const commitResult = await commitProjectChanges(
        projectId,
        commitMessage,
        includeUnstaged,
        worktreePath,
      );
      committed = true;
      onChanges(commitResult.changes);
      if (!pushAfterCommit) {
        onClose();
        return;
      }

      const pushRemote =
        commitResult.changes.upstream && commitResult.changes.upstreamRemote ? null : remote;
      const pushResult = await pushProjectChanges(projectId, pushRemote, worktreePath);
      onChanges(pushResult.changes);
      onClose();
    } catch (cause) {
      const detail = chatWorkspaceErrorMessage(cause);
      setError(committed ? t("提交已完成，但推送失败：{reason}", { reason: detail }) : detail);
    } finally {
      mutationRef.current = null;
      setMutation(null);
      setIsGenerating(false);
    }
  };

  const handlePush = async (): Promise<void> => {
    if (mutationRef.current || generatingRef.current || !canPush) return;
    mutationRef.current = "push";
    setMutation("push");
    setError(null);
    try {
      const result = await pushProjectChanges(projectId, hasUpstream ? null : remote, worktreePath);
      onChanges(result.changes);
      onClose();
    } catch (cause) {
      setError(chatWorkspaceErrorMessage(cause));
    } finally {
      mutationRef.current = null;
      setMutation(null);
    }
  };

  return (
    <Dialog.Root
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isBusy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40 transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-3rem)] w-[42rem] max-w-[calc(100vw-3rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg border bg-background text-foreground shadow-xl outline-none">
          <header className="flex h-14 shrink-0 items-center gap-3 border-b px-5">
            <GitBranch className="size-4 shrink-0 text-muted-foreground" />
            <Dialog.Title className="min-w-0 flex-1 truncate text-base font-semibold">
              {changes.branch ?? "HEAD"}
            </Dialog.Title>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={isBusy}
              aria-label={t("关闭")}
              title={t("关闭")}
              onClick={onClose}
            >
              <X />
            </Button>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <Dialog.Description className="text-sm text-muted-foreground">
              {t("提交 {count} 个文件修改到 {branch}", {
                count: commitFileCount,
                branch: changes.branch ?? "HEAD",
              })}
            </Dialog.Description>

            <div className="relative mt-4">
              <textarea
                autoFocus
                rows={5}
                maxLength={10_000}
                value={message}
                disabled={isBusy}
                aria-label={t("提交信息")}
                placeholder={t("提交信息（留空将自动生成）")}
                className="w-full resize-y rounded-md border bg-background px-3 py-2 pr-10 text-sm leading-6 outline-none placeholder:text-muted-foreground focus-visible:border-ring"
                onChange={(event) => setMessage(event.target.value)}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={!canCommit || isBusy}
                className="absolute top-2 right-2"
                aria-label={t("生成提交信息")}
                title={t("生成提交信息")}
                onClick={() => void handleGenerate()}
              >
                {isGenerating ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
              </Button>
            </div>

            <div className="mt-4 flex items-center gap-3 border-b pb-4 text-sm">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input
                  type="checkbox"
                  checked={includeUnstaged}
                  disabled={isBusy}
                  className="size-4 accent-primary"
                  onChange={(event) => setIncludeUnstaged(event.target.checked)}
                />
                <span>{t("包含未暂存的修改")}</span>
              </label>
              <ChangeTotals changes={changes} />
            </div>

            {!hasUpstream && changes.remotes.length > 0 ? (
              <label className="mt-4 flex items-center gap-3 text-sm">
                <span className="shrink-0 text-muted-foreground">{t("选择远端")}</span>
                <select
                  value={remote}
                  disabled={isBusy}
                  className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 outline-none focus-visible:border-ring"
                  onChange={(event) => setRemote(event.target.value)}
                >
                  {changes.remotes.map((candidate) => (
                    <option key={candidate} value={candidate}>
                      {candidate}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <GitNotice
              changes={changes}
              hasConflicts={hasConflicts}
              includeUnstaged={includeUnstaged}
              isRunning={isRunning}
            />
            {error ? <InlineError message={error} /> : null}

            <div className="mt-4 space-y-1 border-t pt-3">
              <ActionButton
                icon={GitCommitHorizontal}
                label={t("提交修改")}
                pendingLabel={t("正在提交")}
                pending={mutation === "commit"}
                disabled={!canCommit || isBusy}
                onClick={() => void handleCommit(false)}
              />
              <ActionButton
                icon={CloudUpload}
                label={t("提交并推送")}
                pendingLabel={t("正在提交并推送")}
                pending={mutation === "commit-push"}
                disabled={!canCommitAndPush || isBusy}
                onClick={() => void handleCommit(true)}
              />
              <ActionButton
                icon={CloudUpload}
                label={t("推送")}
                pendingLabel={t("正在推送")}
                pending={mutation === "push"}
                disabled={!canPush || isBusy}
                onClick={() => void handlePush()}
              />
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Displays provider-safe diagnostics that help distinguish rejected parameters from other failures. */
function commitMessageGenerationFailureMessage(
  failure: Extract<GenerateCommitMessageResponse, { message: null }>,
): string {
  switch (failure.failureReason) {
    case "stream-aborted":
      return t("提交信息生成已取消，请重试。");
    case "stream-error":
      if (failure.providerErrorParameter?.startsWith("reasoning"))
        return t("模型不支持当前推理参数，请检查模型设置。");
      if (failure.providerStatusCode !== undefined)
        return t("模型请求失败（HTTP {status}），请检查模型配置后重试。", {
          status: String(failure.providerStatusCode),
        });
      return t("模型请求失败，请检查模型配置后重试。");
    case "empty-output":
      return t("模型未返回提交信息，请重试。");
    case "incomplete-output":
      return t("提交信息生成未完整结束，已有输入已保留。");
    case "output-truncated":
      return t("提交信息因达到模型输出上限而被截断，已有输入已保留。");
    case "output-too-long":
      return t("模型返回的提交信息过长，请重试。");
    case "header-too-long":
      return t("模型返回的提交标题超过 72 个字符，已有输入已保留。");
    case "invalid-header":
    case "invalid-body":
      return t("模型返回的提交信息格式无效，请重试。");
    default:
      return t("无法生成提交信息，请检查模型或重试。");
  }
}

function ChangeTotals({ changes }: { readonly changes: ProjectChanges }) {
  return (
    <span className="flex shrink-0 gap-2 font-mono text-sm tabular-nums">
      <span className="text-emerald-600 dark:text-emerald-400">+{changes.additions}</span>
      <span className="text-red-600 dark:text-red-400">-{changes.deletions}</span>
    </span>
  );
}

function GitNotice({
  changes,
  hasConflicts,
  includeUnstaged,
  isRunning,
}: {
  readonly changes: ProjectChanges;
  readonly hasConflicts: boolean;
  readonly includeUnstaged: boolean;
  readonly isRunning: boolean;
}) {
  if (isRunning) return <InlineError message={t("会话运行期间无法执行 Git 写操作。")} />;
  if (hasConflicts) return <InlineError message={t("存在未解决的冲突")} />;
  if (!includeUnstaged && !changes.hasStagedChanges) {
    return <InlineError message={t("没有已暂存的修改")} muted />;
  }
  if (!changes.upstream && changes.remotes.length === 0) {
    return <InlineError message={t("当前项目没有配置远端仓库")} muted />;
  }
  if (changes.behind) {
    return (
      <InlineError message={t("本地落后远端 {count} 个提交", { count: changes.behind })} muted />
    );
  }
  if (changes.ahead) {
    return (
      <InlineError message={t("本地领先远端 {count} 个提交", { count: changes.ahead })} muted />
    );
  }
  return null;
}

function InlineError({
  message,
  muted = false,
}: {
  readonly message: string;
  readonly muted?: boolean;
}) {
  return (
    <p
      role={muted ? undefined : "alert"}
      className={`mt-3 flex items-start gap-2 text-xs ${muted ? "text-muted-foreground" : "text-destructive"}`}
    >
      <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
      <span>{message}</span>
    </p>
  );
}

function ActionButton({
  icon: Icon,
  label,
  pendingLabel,
  pending,
  disabled,
  onClick,
}: {
  readonly icon: typeof GitCommitHorizontal;
  readonly label: string;
  readonly pendingLabel: string;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      className="h-10 w-full justify-start gap-3 px-3 text-sm"
      disabled={disabled}
      onClick={onClick}
    >
      {pending ? <LoaderCircle className="animate-spin" /> : <Icon />}
      <span>{pending ? pendingLabel : label}</span>
    </Button>
  );
}
