import { useState } from "react";
import { ArrowLeft, ChevronRight, FileCode2, FileDiff, FileText, X } from "lucide-react";

import type {
  ResponseFileChange,
  ResponseFileChangesData,
  ResponseFileOperation,
} from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { t, useLocaleStore } from "@/lib/i18n";
import { UnifiedDiffView } from "./file-diff-view";
import { ProjectFileContentView } from "./project-file-content-view";
import { ResponseFileChangeBadge } from "./response-file-change-badge";

/** 展示回复的新增、修改与删除，按操作顺序查看历史差异或实际存在的当前原文。 */
export function ResponseReviewSidebar({
  projectId,
  worktreePath,
  changes,
  initialPath,
  onClose,
  active = true,
}: {
  readonly projectId: string | null;
  readonly worktreePath: string | null;
  readonly changes: ResponseFileChangesData;
  readonly initialPath: string | null;
  readonly onClose?: () => void;
  readonly active?: boolean;
}) {
  useLocaleStore((state) => state.locale);
  const [selectedPath, setSelectedPath] = useState<string | null>(() =>
    initialPath && changes.files.some(({ path }) => path === initialPath) ? initialPath : null,
  );
  const [fileView, setFileView] = useState<"diff" | "content">("diff");
  const selectedChange = changes.files.find(({ path }) => path === selectedPath) ?? null;
  const selectedOperations = changes.operations.filter(
    (operation) => operation.path === selectedPath,
  );
  const cumulative = changes.operations.length > changes.totalFiles;
  const unknownLines =
    changes.lineCountsIncomplete ||
    changes.files.some((file) => file.additions === null || file.deletions === null);
  const allLinesUnknown = changes.operations.every(
    (operation) => operation.additions === null && operation.deletions === null,
  );

  if (!active) return null;
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <FileDiff className="size-4 shrink-0" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{t("本次变更")}</h2>
        {allLinesUnknown ? (
          <span className="text-xs text-muted-foreground">{t("行数未知")}</span>
        ) : (
          <ChangeTotals additions={changes.additions} deletions={changes.deletions} />
        )}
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

      {cumulative || (unknownLines && !allLinesUnknown) || changes.captureTruncated ? (
        <div className="shrink-0 space-y-1 border-b px-3 py-2 text-xs text-muted-foreground">
          {cumulative ? <p>{t("行数按每次变更累计，差异按变更顺序展示。")}</p> : null}
          {unknownLines && !allLinesUnknown ? <p>{t("仅统计已知行数")}</p> : null}
          {changes.captureTruncated ? <p>{t("文件采集达到上限，可能还有未记录的变更。")}</p> : null}
        </div>
      ) : null}

      {selectedPath ? (
        <>
          <div className="flex h-11 shrink-0 items-center gap-1.5 border-b px-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("返回变更文件列表")}
              title={t("返回变更文件列表")}
              onClick={() => setSelectedPath(null)}
            >
              <ArrowLeft />
            </Button>
            <span className="min-w-0 flex-1 truncate text-xs font-medium" title={selectedPath}>
              {selectedPath}
            </span>
            {selectedChange ? (
              <>
                <ResponseFileChangeBadge kind={selectedChange.kind} />
                <ResponseChangeStats change={selectedChange} />
              </>
            ) : null}
          </div>
          <div
            className="flex shrink-0 gap-1 border-b px-3 py-2"
            role="group"
            aria-label={t("文件视图")}
          >
            <Button
              type="button"
              variant={fileView === "diff" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={fileView === "diff"}
              onClick={() => setFileView("diff")}
            >
              <FileDiff />
              {t("差异")}
            </Button>
            <Button
              type="button"
              variant={fileView === "content" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={fileView === "content"}
              title={t("查看当前文件内容")}
              onClick={() => setFileView("content")}
            >
              <FileText />
              {t("原文")}
            </Button>
          </div>
          {fileView === "content" ? (
            <ProjectFileContentView
              key={selectedPath}
              projectId={projectId}
              worktreePath={worktreePath}
              path={selectedPath}
              active={active}
              {...(selectedChange?.kind === "deleted"
                ? { missingFileMessage: "该文件已删除，当前原文不存在。请切换到差异查看删除内容。" }
                : {})}
            />
          ) : (
            <>
              {changes.patchTruncated ? (
                <div className="border-b bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                  差异内容已截断
                </div>
              ) : null}
              {selectedOperations.length > 0 ? (
                <div className="min-h-0 flex-1 overflow-auto">
                  {selectedOperations.map((operation, index) => (
                    <section key={JSON.stringify([operation.toolCallId, operation.path, index])}>
                      {selectedOperations.length > 1 ? (
                        <div className="flex items-center gap-2 border-y bg-muted/40 px-3 py-2 text-xs font-medium">
                          {t("第 {count} 次变更", { count: index + 1 })}
                          <ResponseFileChangeBadge kind={operation.kind} />
                        </div>
                      ) : null}
                      {operation.diffUnavailableReason ||
                      (operation.additions === null && operation.deletions === null) ? (
                        <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground">
                          <FileCode2 className="size-4 shrink-0" />
                          <p>{unavailableDiffMessage(operation)}</p>
                        </div>
                      ) : (
                        <UnifiedDiffView patch={operation.patch || t("没有可显示的文本差异")} />
                      )}
                    </section>
                  ))}
                </div>
              ) : (
                <UnifiedDiffView patch={t("没有可显示的文本差异")} />
              )}
            </>
          )}
        </>
      ) : (
        <>
          <div className="flex min-h-11 shrink-0 items-center gap-2 border-b px-3 text-xs text-muted-foreground">
            <span>{changes.totalFiles} 个文件</span>
            {changes.omittedFiles > 0 ? <span>· 已省略 {changes.omittedFiles} 个</span> : null}
          </div>
          <div
            className="min-h-0 flex-1 overflow-y-auto p-2"
            role="list"
            aria-label={t("变更文件列表")}
          >
            {changes.files.map((change) => (
              <ResponseChangeFileButton
                key={`${change.previousPath ?? ""}:${change.path}`}
                change={change}
                onSelect={() => {
                  setSelectedPath(change.path);
                  setFileView("diff");
                }}
              />
            ))}
          </div>
        </>
      )}
    </>
  );
}

function ResponseChangeFileButton({
  change,
  onSelect,
}: {
  readonly change: ResponseFileChange;
  readonly onSelect: () => void;
}) {
  const separator = change.path.lastIndexOf("/");
  const directory = separator < 0 ? "" : change.path.slice(0, separator + 1);
  const name = separator < 0 ? change.path : change.path.slice(separator + 1);
  return (
    <button
      type="button"
      role="listitem"
      title={change.path}
      className="group/file flex h-11 w-full min-w-0 items-center gap-2 rounded-md border border-transparent px-2 text-left text-sm hover:border-border hover:bg-muted/80 focus-visible:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring/60"
      onClick={onSelect}
    >
      <FileTypeBadge path={change.path} />
      <span className="min-w-0 flex-1 truncate">
        <span className="text-muted-foreground">{directory}</span>
        {name}
      </span>
      <ResponseFileChangeBadge kind={change.kind} />
      <ResponseChangeStats change={change} />
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/50" />
    </button>
  );
}

function FileTypeBadge({ path }: { readonly path: string }) {
  const extension = path.includes(".") ? path.split(".").at(-1)?.toUpperCase() : "FILE";
  const label = extension && extension.length <= 4 ? extension : "FILE";
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-sky-500/10 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
      {label}
    </span>
  );
}

function ResponseChangeStats({ change }: { readonly change: ResponseFileChange }) {
  if (change.additions === null && change.deletions === null) {
    return <span className="shrink-0 text-[11px] text-muted-foreground">{t("行数未知")}</span>;
  }
  return <ChangeTotals additions={change.additions} deletions={change.deletions} />;
}

/** Explains why a persisted operation has no text without losing its file status or earlier diffs. */
function unavailableDiffMessage(operation: ResponseFileOperation): string {
  switch (operation.diffUnavailableReason) {
    case "binary":
      return t("二进制文件不显示文本差异");
    case "too-large":
      return t("文件超过 200 KiB，未保存文本差异。");
    case "capture-limit":
      return t("本次命令的文本快照达到上限，未保存此文件的文本差异。");
    case "unreadable":
      return t("无法读取变更前的文件内容，未保存文本差异。");
    default:
      return t("此变更没有可用的文本快照。");
  }
}

function ChangeTotals({
  additions,
  deletions,
}: {
  readonly additions: number | null;
  readonly deletions: number | null;
}) {
  return (
    <span className="flex shrink-0 gap-1 font-mono text-xs tabular-nums">
      <span className="text-emerald-600 dark:text-emerald-400">+{additions ?? "?"}</span>
      <span className="text-red-600 dark:text-red-400">-{deletions ?? "?"}</span>
    </span>
  );
}
