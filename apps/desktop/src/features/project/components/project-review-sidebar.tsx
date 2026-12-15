import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronRight,
  FileMinus,
  FilePen,
  FilePlus,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  RefreshCw,
  TriangleAlert,
  X,
} from "lucide-react";

import type {
  ProjectChange,
  ProjectChangeKind,
  ProjectChanges,
  ProjectFileDiff,
  ResponseFileChangesData,
} from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { UnifiedDiffView } from "@/features/project/components/file-diff-view";
import { ProjectGitDialog } from "@/features/project/components/project-git-dialog";
import { ResponseReviewSidebar } from "@/features/project/components/response-review-sidebar";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { getProjectChanges, getProjectFileDiff } from "@/features/project/api/projects";

interface ProjectReviewSidebarProps {
  readonly projectId: string | null;
  readonly worktreePath: string | null;
  readonly sessionId: string | null;
  readonly isRunning: boolean;
  readonly responseChanges: ResponseFileChangesData | null;
  readonly responseSelectedPath: string | null;
  readonly onClose?: () => void;
  /** Hidden Tabs retain their selection but cancel read requests. */
  readonly active?: boolean;
}

/** Displays the active project's changed files and a read-only diff preview. */
export function ProjectReviewSidebar({
  projectId,
  worktreePath,
  sessionId,
  isRunning,
  responseChanges,
  responseSelectedPath,
  onClose,
  active = true,
}: ProjectReviewSidebarProps) {
  const [changes, setChanges] = useState<ProjectChanges | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diff, setDiff] = useState<ProjectFileDiff | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [isLoadingSummary, setIsLoadingSummary] = useState(false);
  const [isLoadingDiff, setIsLoadingDiff] = useState(false);
  const [isGitDialogOpen, setIsGitDialogOpen] = useState(false);
  const previousRunning = useRef(isRunning);
  const summaryRequestId = useRef(0);
  const summaryController = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    if (!projectId || responseChanges || !active) return;
    summaryController.current?.abort();
    const controller = new AbortController();
    summaryController.current = controller;
    const requestId = ++summaryRequestId.current;
    setIsLoadingSummary(true);
    setSummaryError(null);
    void getProjectChanges(projectId, controller.signal, worktreePath)
      .then((nextChanges) => {
        if (controller.signal.aborted || requestId !== summaryRequestId.current) return;
        setChanges(nextChanges);
        setSelectedPath((current) =>
          current && nextChanges.files.some(({ path }) => path === current) ? current : null,
        );
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted && requestId === summaryRequestId.current) {
          setChanges(null);
          setSummaryError(chatWorkspaceErrorMessage(cause));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === summaryRequestId.current) {
          setIsLoadingSummary(false);
        }
      });
    return () => controller.abort();
  }, [projectId, worktreePath, responseChanges, active]);

  useEffect(() => {
    setSelectedPath(null);
    setDiff(null);
    setDiffError(null);
    setChanges(null);
    setIsGitDialogOpen(false);
    if (responseChanges) {
      setSummaryError(null);
      setIsLoadingSummary(false);
      return;
    }
    if (!projectId) {
      setSummaryError(null);
      setIsLoadingSummary(false);
      return;
    }
  }, [projectId, worktreePath, responseChanges]);

  useEffect(() => {
    if (!active) {
      summaryController.current?.abort();
      setChanges(null);
      setDiff(null);
      setSummaryError(null);
      setDiffError(null);
      setIsLoadingSummary(false);
      setIsLoadingDiff(false);
      setIsGitDialogOpen(false);
      return;
    }
    refresh();
    return () => summaryController.current?.abort();
  }, [active, refresh]);

  useEffect(() => setIsGitDialogOpen(false), [sessionId]);

  useEffect(() => {
    const runJustEnded = previousRunning.current && !isRunning;
    previousRunning.current = isRunning;
    if (runJustEnded && !responseChanges) return refresh();
    return undefined;
  }, [isRunning, refresh, responseChanges]);

  useEffect(() => {
    if (!active) return;
    if (!projectId || responseChanges || !selectedPath) {
      setDiff(null);
      setDiffError(null);
      setIsLoadingDiff(false);
      return;
    }
    const controller = new AbortController();
    setIsLoadingDiff(true);
    setDiffError(null);
    void getProjectFileDiff(projectId, selectedPath, controller.signal, worktreePath)
      .then((nextDiff) => {
        if (!controller.signal.aborted) setDiff(nextDiff);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setDiffError(chatWorkspaceErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoadingDiff(false);
      });
    return () => controller.abort();
  }, [projectId, worktreePath, responseChanges, selectedPath, active]);

  if (responseChanges) {
    return (
      <ResponseReviewSidebar
        key={`${responseChanges.targetEntryId}:${responseSelectedPath ?? ""}`}
        projectId={projectId}
        worktreePath={worktreePath}
        changes={responseChanges}
        initialPath={responseSelectedPath}
        active={active}
        {...(onClose ? { onClose } : {})}
      />
    );
  }
  if (!active) return null;
  const selectedChange = changes?.files.find(({ path }) => path === selectedPath) ?? null;
  const canOpenGit = Boolean(projectId && changes?.isGitRepository);

  const applyChanges = (nextChanges: ProjectChanges) => {
    summaryRequestId.current += 1;
    setChanges(nextChanges);
    setSummaryError(null);
    setIsLoadingSummary(false);
    setSelectedPath((current) =>
      current && nextChanges.files.some(({ path }) => path === current) ? current : null,
    );
    setDiff(null);
    setDiffError(null);
  };

  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <FolderGit2 className="size-4 shrink-0" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">文件变更</h2>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={!canOpenGit || isRunning || isLoadingSummary}
          title="提交和推送"
          onClick={() => setIsGitDialogOpen(true)}
        >
          <GitCommitHorizontal />
          Git
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={!projectId || isLoadingSummary}
          aria-label="刷新文件变更"
          title="刷新文件变更"
          onClick={refresh}
        >
          <RefreshCw className={isLoadingSummary ? "animate-spin" : undefined} />
        </Button>
        {onClose ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="关闭"
            title="关闭"
            onClick={onClose}
          >
            <X />
          </Button>
        ) : null}
      </header>

      {selectedPath ? (
        <>
          <div className="flex h-11 shrink-0 items-center gap-1.5 border-b px-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="返回文件列表"
              title="返回文件列表"
              onClick={() => setSelectedPath(null)}
            >
              <ArrowLeft />
            </Button>
            <span className="min-w-0 flex-1 truncate text-xs font-medium" title={selectedPath}>
              {selectedPath}
            </span>
            {selectedChange ? <ChangeStats change={selectedChange} /> : null}
          </div>
          <ProjectDiffView diff={diff} error={diffError} isLoading={isLoadingDiff} />
        </>
      ) : (
        <>
          <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
            <GitBranch className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm" title={changes?.branch ?? undefined}>
              {branchLabel(changes)}
            </span>
            {changes?.isGitRepository ? (
              <span className="shrink-0 font-mono text-xs tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">+{changes.additions}</span>{" "}
                <span className="text-red-600 dark:text-red-400">-{changes.deletions}</span>
              </span>
            ) : null}
          </div>
          <ReviewSummary
            projectId={projectId}
            changes={changes}
            error={summaryError}
            isLoading={isLoadingSummary}
            onSelect={setSelectedPath}
          />
        </>
      )}
      {projectId && changes ? (
        <ProjectGitDialog
          key={`${projectId}:${worktreePath ?? ""}:${sessionId ?? ""}`}
          projectId={projectId}
          worktreePath={worktreePath}
          changes={changes}
          isOpen={isGitDialogOpen && active}
          isRunning={isRunning}
          onClose={() => setIsGitDialogOpen(false)}
          onChanges={applyChanges}
        />
      ) : null}
    </>
  );
}

function ReviewSummary({
  projectId,
  changes,
  error,
  isLoading,
  onSelect,
}: {
  readonly projectId: string | null;
  readonly changes: ProjectChanges | null;
  readonly error: string | null;
  readonly isLoading: boolean;
  readonly onSelect: (path: string) => void;
}) {
  if (!projectId) return <ReviewStatus icon={FolderGit2} message="选择项目后查看文件变更" />;
  if (isLoading && !changes) {
    return (
      <div className="space-y-2 p-3" aria-label="正在加载文件变更">
        <div className="h-10 animate-pulse rounded-md bg-muted" />
        <div className="h-10 animate-pulse rounded-md bg-muted" />
        <div className="h-10 animate-pulse rounded-md bg-muted" />
      </div>
    );
  }
  if (error) return <ReviewStatus icon={AlertCircle} message={error} />;
  if (!changes?.isGitRepository) {
    return <ReviewStatus icon={FolderGit2} message="当前项目未启用 Git，无法查看文件变更" />;
  }
  if (changes.files.length === 0) {
    return <ReviewStatus icon={Check} message="没有待审阅的文件变更" />;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2" role="list" aria-label="修改文件列表">
      {changes.files.map((change) => (
        <ChangeFileButton key={change.path} change={change} onSelect={onSelect} />
      ))}
    </div>
  );
}

function ChangeFileButton({
  change,
  onSelect,
}: {
  readonly change: ProjectChange;
  readonly onSelect: (path: string) => void;
}) {
  const Icon = changeIcon(change.kind);
  const separator = change.path.lastIndexOf("/");
  const directory = separator < 0 ? "" : change.path.slice(0, separator + 1);
  const name = separator < 0 ? change.path : change.path.slice(separator + 1);
  return (
    <button
      type="button"
      role="listitem"
      title={change.path}
      className="group/file flex h-10 w-full min-w-0 items-center gap-2 rounded-md border border-transparent px-2 text-left text-sm hover:border-border hover:bg-muted/80 focus-visible:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring/60"
      onClick={() => onSelect(change.path)}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">
        <span className="text-muted-foreground">{directory}</span>
        {name}
      </span>
      <ChangeStats change={change} />
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/50" />
    </button>
  );
}

function ChangeStats({ change }: { readonly change: ProjectChange }) {
  if (change.additions === null && change.deletions === null) {
    return <span className="shrink-0 text-[11px] text-muted-foreground">二进制</span>;
  }
  return (
    <span className="flex shrink-0 gap-1 font-mono text-xs tabular-nums">
      <span className="text-emerald-600 dark:text-emerald-400">+{change.additions ?? 0}</span>
      <span className="text-red-600 dark:text-red-400">-{change.deletions ?? 0}</span>
    </span>
  );
}

function ProjectDiffView({
  diff,
  error,
  isLoading,
}: {
  readonly diff: ProjectFileDiff | null;
  readonly error: string | null;
  readonly isLoading: boolean;
}) {
  if (isLoading) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        正在加载文件差异…
      </div>
    );
  }
  if (error) return <ReviewStatus icon={AlertCircle} message={error} />;
  if (!diff) return <ReviewStatus icon={AlertCircle} message="没有可显示的文件差异" />;
  if (diff.binary) return <ReviewStatus icon={FilePen} message="二进制文件不显示文本差异" />;
  return <UnifiedDiffView patch={diff.patch || "没有可显示的文本差异"} />;
}

function ReviewStatus({
  icon: Icon,
  message,
}: {
  readonly icon: typeof Check;
  readonly message: string;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-8 text-center text-sm text-muted-foreground">
      <Icon className="size-5" />
      <p className="break-words">{message}</p>
    </div>
  );
}

function branchLabel(changes: ProjectChanges | null): string {
  if (!changes?.isGitRepository) return "Git 文件变更";
  if (changes.branch) return changes.branch;
  return changes.hasHead ? "detached HEAD" : "尚无提交";
}

function changeIcon(kind: ProjectChangeKind) {
  switch (kind) {
    case "added":
      return FilePlus;
    case "deleted":
      return FileMinus;
    case "conflicted":
      return TriangleAlert;
    case "modified":
    case "renamed":
    case "copied":
      return FilePen;
  }
}
