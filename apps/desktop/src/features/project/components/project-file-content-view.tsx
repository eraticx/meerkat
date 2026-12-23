import { useEffect, useState } from "react";
import { AlertCircle, FileText, LoaderCircle } from "lucide-react";

import { MeerkatApiError } from "@meerkat/local-client";
import type { ProjectFilePreview } from "@meerkat/protocol";

import { ProjectFileSourceView } from "./project-file-source-view";
import { MarkdownContent } from "@/components/chat/markdown-content";
import { getProjectFilePreview } from "@/features/project/api/projects";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { t, useLocaleStore } from "@/lib/i18n";

/**
 * 只读展示指定项目或工作树中的当前文件内容；带行号时展示可定位的源码。
 * 路径切换、隐藏或卸载时取消读取；缺失文件可使用调用方提供的上下文提示，重新创建后仍读取当前内容。
 */
export function ProjectFileContentView({
  projectId,
  worktreePath,
  path,
  line = null,
  navigationId = "",
  missingFileMessage,
  active = true,
  onFileLinkClick,
}: {
  readonly projectId: string | null;
  readonly worktreePath: string | null;
  readonly path: string;
  /** One-based source line; null preserves the default text/Markdown document rendering. */
  readonly line?: number | null;
  /** Unique open request used to refresh current content and restore an unchanged source location. */
  readonly navigationId?: string;
  /** Optional explanation used only when the API confirms this file has no current preview. */
  readonly missingFileMessage?: string;
  /** Suspends reads when its containing Tab is hidden. */
  readonly active?: boolean;
  readonly onFileLinkClick?: (target: string) => boolean;
}) {
  useLocaleStore((state) => state.locale);
  const [preview, setPreview] = useState<ProjectFilePreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!active) return;
    if (!projectId) return;
    const controller = new AbortController();
    void getProjectFilePreview(projectId, path, controller.signal, worktreePath)
      .then((file) => {
        if (!controller.signal.aborted) setPreview(file);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(
            missingFileMessage &&
              cause instanceof MeerkatApiError &&
              cause.code === "PROJECT_FILE_NOT_FOUND"
              ? t(missingFileMessage)
              : chatWorkspaceErrorMessage(cause),
          );
        }
      });
    return () => controller.abort();
  }, [projectId, worktreePath, path, active, navigationId, missingFileMessage]);

  if (!active) return null;
  if (!projectId || error) {
    return (
      <div
        role={error ? "alert" : "status"}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-8 text-center text-sm text-muted-foreground"
      >
        <AlertCircle className="size-5" />
        <p>{error ?? t("选择项目后查看文件内容")}</p>
      </div>
    );
  }
  if (!preview) {
    return (
      <div
        role="status"
        className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <LoaderCircle className="size-4 animate-spin" />
        <span>{t("正在加载文件")}</span>
      </div>
    );
  }
  if (line !== null) {
    return (
      <ProjectFileSourceView
        content={preview.content}
        line={line}
        navigationId={navigationId}
        active={active}
      />
    );
  }
  if (!preview.content) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
        <FileText className="size-5" />
        <p>{t("文件内容为空")}</p>
      </div>
    );
  }

  return (
    <div
      className="min-h-0 flex-1 overflow-auto bg-card p-6 text-sm dark:bg-background"
      data-locale-skip
    >
      {/\.(md|markdown|mdown|mkd)$/i.test(preview.path) ? (
        <div className="mx-auto max-w-3xl">
          <MarkdownContent
            text={preview.content}
            variant="document"
            {...(onFileLinkClick ? { onFileLinkClick } : {})}
          />
        </div>
      ) : (
        <pre className="font-mono text-xs leading-6">{preview.content}</pre>
      )}
    </div>
  );
}
