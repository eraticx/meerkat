import { useEffect } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  FileText,
  Folder,
  LoaderCircle,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { Project } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { ProjectFileContentView } from "./project-file-content-view";
import {
  browserPathName,
  useProjectFileBrowser,
} from "@/features/project/hooks/use-project-file-browser";
import { t, useTranslation } from "@/lib/i18n";

/** Read-only, per-Tab project navigation; directory pages and global path search are separate surfaces. */
export function ProjectFileBrowser({
  project,
  worktreePath,
  active,
  onTitleChange,
}: {
  readonly project: Project | null;
  readonly worktreePath: string | null;
  readonly active: boolean;
  readonly onTitleChange: (title: string) => void;
}) {
  useTranslation();
  const browser = useProjectFileBrowser(project, worktreePath, active);
  const name = browser.breadcrumbs.at(-1)?.label;
  const title = `${t("文件浏览器")}${name ? ` · ${name}` : ""}`;
  useEffect(() => onTitleChange(title), [onTitleChange, title]);

  if (!active) return null;
  if (!project)
    return (
      <div role="status" className="p-6 text-sm text-muted-foreground">
        {t("选择项目后浏览文件")}
      </div>
    );
  const entries = browser.searchQuery ? browser.files : (browser.page?.entries ?? []);
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <Folder className="size-4 shrink-0" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{t("文件浏览器")}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={browser.loading}
          title={t("刷新文件列表")}
          aria-label={t("刷新文件列表")}
          onClick={browser.refresh}
        >
          <RefreshCw className={browser.loading ? "animate-spin" : undefined} />
        </Button>
      </header>
      {browser.selectedPath ? (
        <>
          <div className="flex h-11 shrink-0 items-center gap-2 border-b px-2">
            <Button
              variant="ghost"
              size="icon-sm"
              title={t("返回文件列表")}
              aria-label={t("返回文件列表")}
              onClick={browser.back}
            >
              <ArrowLeft />
            </Button>
            <span className="min-w-0 truncate text-xs" title={browser.selectedPath}>
              {browser.selectedPath}
            </span>
          </div>
          <ProjectFileContentView
            key={`${browser.selectedPath}:${browser.revision}`}
            projectId={project.id}
            worktreePath={worktreePath}
            path={browser.selectedPath}
            active={active}
          />
        </>
      ) : (
        <>
          {browser.roots.length > 1 ? (
            <label className="flex shrink-0 items-center gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
              {t("浏览根目录")}
              <select
                aria-label={t("浏览根目录")}
                value={browser.location.root}
                onChange={(event) => browser.navigate(event.target.value)}
                className="min-w-0 flex-1 rounded border bg-background p-1 text-foreground focus-visible:outline-ring"
              >
                {browser.roots.map((root, index) => (
                  <option key={root.reference} value={root.reference}>
                    {index === 0 ? `${t("主目录")} · ` : ""}
                    {root.path}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="shrink-0 border-b p-3">
            <div className="flex items-center gap-2 rounded-md border px-2 focus-within:border-ring">
              <Search className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                aria-label={t("搜索文件名或路径")}
                placeholder={t("搜索文件名或路径")}
                maxLength={256}
                value={browser.query}
                onChange={(event) => browser.setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && !event.nativeEvent.isComposing)
                    browser.setQuery("");
                }}
                className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none"
              />
              {browser.query ? (
                <button
                  type="button"
                  aria-label={t("清空文件搜索")}
                  title={t("清空文件搜索")}
                  className="rounded p-1 hover:bg-muted focus-visible:outline-ring"
                  onClick={() => browser.setQuery("")}
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>
            {browser.searchQuery ? (
              <p className="mt-2 text-[11px] text-muted-foreground">
                {t("搜索整个项目的文件名和路径，遵循现有忽略规则")}
              </p>
            ) : null}
          </div>
          {!browser.searchQuery ? (
            <nav
              aria-label={t("文件目录导航")}
              className="flex min-h-10 shrink-0 items-center gap-1 overflow-x-auto border-b px-2 text-xs"
            >
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={browser.breadcrumbs.length < 2}
                title={t("返回上级目录")}
                aria-label={t("返回上级目录")}
                onClick={() => {
                  const parent = browser.breadcrumbs.at(-2);
                  if (parent) browser.navigate(parent.path);
                }}
              >
                <ArrowUp />
              </Button>
              {browser.breadcrumbs.map((crumb, index) => (
                <span key={crumb.path} className="flex shrink-0 items-center gap-1">
                  {index > 0 ? <ChevronRight className="size-3 text-muted-foreground" /> : null}
                  <button
                    type="button"
                    aria-current={index === browser.breadcrumbs.length - 1 ? "page" : undefined}
                    title={crumb.label}
                    onClick={() => browser.navigate(crumb.path)}
                    className="max-w-36 truncate rounded px-1 py-1 hover:bg-muted focus-visible:outline-ring"
                  >
                    {crumb.label}
                  </button>
                </span>
              ))}
            </nav>
          ) : null}
          {browser.error ? (
            <div
              role="alert"
              className="flex items-start gap-2 border-b p-3 text-xs text-destructive"
            >
              <AlertCircle className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{browser.error}</span>
              <Button variant="ghost" size="xs" onClick={browser.retry}>
                {t("重试")}
              </Button>
            </div>
          ) : null}
          <div
            className="min-h-0 flex-1 overflow-y-auto p-2"
            aria-label={t(browser.searchQuery ? "搜索结果" : "项目文件和文件夹")}
          >
            {entries.map((entry) => {
              const Icon = entry.kind === "directory" ? Folder : FileText;
              return (
                <button
                  key={entry.path}
                  type="button"
                  title={entry.path}
                  onClick={() => browser.select(entry)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs">{browserPathName(entry.path)}</span>
                    {browser.searchQuery ? (
                      <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                        {entry.path}
                      </span>
                    ) : null}
                  </span>
                  {entry.kind === "directory" ? (
                    <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
                  ) : null}
                </button>
              );
            })}
            {browser.loading ? (
              <div
                role="status"
                className="flex items-center justify-center gap-2 p-6 text-xs text-muted-foreground"
              >
                <LoaderCircle className="size-4 animate-spin" />
                {t("正在读取文件列表")}
              </div>
            ) : !entries.length && !browser.error ? (
              <p role="status" className="p-6 text-center text-xs text-muted-foreground">
                {t(browser.searchQuery ? "未找到匹配文件或文件夹" : "当前目录为空")}
              </p>
            ) : null}
            {!browser.searchQuery &&
            browser.page?.nextOffset !== null &&
            browser.page?.nextOffset !== undefined ? (
              <Button
                variant="ghost"
                size="sm"
                className="mt-2 w-full"
                disabled={browser.loading}
                onClick={browser.loadMore}
              >
                {t("加载更多")}
              </Button>
            ) : null}
          </div>
          {browser.searchQuery && entries.length >= 20 ? (
            <p
              role="status"
              className="shrink-0 border-t px-3 py-2 text-[11px] text-muted-foreground"
            >
              {t("最多显示 20 项，请细化关键词")}
            </p>
          ) : null}
        </>
      )}
    </>
  );
}
