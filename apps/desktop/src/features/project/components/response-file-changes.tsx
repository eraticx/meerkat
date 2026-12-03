import { ChevronRight, FileDiff } from "lucide-react";

import type { ResponseFileChange, ResponseFileChangesData } from "@meerkat/protocol";

import { t, useLocaleStore } from "@/lib/i18n";
import { ResponseFileChangeBadge } from "./response-file-change-badge";

/** Displays one persisted file summary and opens its historical diff in the review sidebar. */
export function ResponseFileChanges({
  changes,
  onOpenSidebar,
}: {
  readonly changes: ResponseFileChangesData;
  readonly onOpenSidebar: (changes: ResponseFileChangesData, path: string | null) => void;
}) {
  useLocaleStore((state) => state.locale);
  const unknownLines =
    changes.lineCountsIncomplete ||
    changes.files.some((file) => file.additions === null || file.deletions === null);
  const allLinesUnknown = changes.operations.every(
    (operation) => operation.additions === null && operation.deletions === null,
  );

  return (
    <section className="mt-3 overflow-hidden rounded-lg border border-border/70 bg-background shadow-xs">
      <button
        type="button"
        className="flex min-h-14 w-full items-center gap-3 border-b px-3 py-2 text-left hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/60"
        onClick={() => onOpenSidebar(changes, null)}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <FileDiff className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">
            {t("文件变更 · {count} 个文件", { count: changes.totalFiles })}
          </span>
          {allLinesUnknown ? (
            <span className="block text-xs text-muted-foreground">{t("行数未知")}</span>
          ) : (
            <ChangeTotals additions={changes.additions} deletions={changes.deletions} />
          )}
          {unknownLines && !allLinesUnknown ? (
            <span className="block text-xs text-muted-foreground">{t("仅统计已知行数")}</span>
          ) : null}
          {changes.operations.length > changes.totalFiles ? (
            <span className="block text-xs text-muted-foreground">{t("累计变更")}</span>
          ) : null}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
      </button>

      <div className="max-h-72 overflow-y-auto px-2 py-1">
        {changes.files.map((file) => (
          <ChangedFileRow
            key={`${file.previousPath ?? ""}:${file.path}`}
            file={file}
            onSelect={() => onOpenSidebar(changes, file.path)}
          />
        ))}
        {changes.omittedFiles > 0 ? (
          <div className="px-2 py-2 text-xs text-muted-foreground">
            {t("已省略 {count} 个文件", { count: changes.omittedFiles })}
          </div>
        ) : null}
      </div>
      {changes.captureTruncated ? (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          {t("文件采集达到上限，可能还有未记录的变更。")}
        </p>
      ) : null}
    </section>
  );
}

function ChangedFileRow({
  file,
  onSelect,
}: {
  readonly file: ResponseFileChange;
  readonly onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="group flex min-h-10 w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/60"
      aria-label={t("文件差异：{path}", { path: file.path })}
      onClick={onSelect}
    >
      <FileTypeBadge path={file.path} />
      <span className="min-w-0 flex-1 truncate text-sm" title={file.path} data-locale-skip>
        {splitPath(file.path).directory}
        <span className="text-foreground">{splitPath(file.path).name}</span>
      </span>
      <ResponseFileChangeBadge kind={file.kind} />
      <FileChangeTotals file={file} />
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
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

function splitPath(path: string): { directory: string; name: string } {
  const separator = path.lastIndexOf("/");
  return separator < 0
    ? { directory: "", name: path }
    : { directory: `${path.slice(0, separator + 1)}`, name: path.slice(separator + 1) };
}

function FileChangeTotals({ file }: { readonly file: ResponseFileChange }) {
  return file.additions === null && file.deletions === null ? (
    <span className="shrink-0 text-xs text-muted-foreground">{t("行数未知")}</span>
  ) : (
    <ChangeTotals additions={file.additions} deletions={file.deletions} />
  );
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
