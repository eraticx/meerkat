import { useEffect } from "react";
import { FileText } from "lucide-react";

import { TraceSidebar } from "@/features/session/components/traces/session-trace-panel";
import { useSessionTraces } from "@/features/session/hooks/use-session-traces";
import { SessionPlanSidebar } from "@/features/session/components/planning/session-plan-sidebar";
import { ProjectReviewSidebar } from "@/features/project/components/project-review-sidebar";
import { ResponseReviewSidebar } from "@/features/project/components/response-review-sidebar";
import { ProjectFileBrowser } from "@/features/project/components/project-file-browser";
import { ProjectFileContentView } from "@/features/project/components/project-file-content-view";
import { browserPathName } from "@/features/project/hooks/use-project-file-browser";
import { useEventCallback } from "@/hooks/use-event-callback";
import { t, useTranslation } from "@/lib/i18n";
import type { RightTabPageProps, RightTabRequest } from "./types";

/** Adapts current project context without moving Git behavior into the Tab host. */
export function GitTabPage({ context, active }: RightTabPageProps) {
  return (
    <ProjectReviewSidebar
      projectId={context.projectId}
      worktreePath={context.worktreePath}
      sessionId={context.sessionId}
      isRunning={context.isRunning}
      active={active}
      responseChanges={null}
      responseSelectedPath={null}
    />
  );
}

/** Each mounted instance owns one independent browser state. */
export function FilesTabPage({ context, active, setTitle }: RightTabPageProps) {
  return (
    <ProjectFileBrowser
      project={context.project}
      worktreePath={context.worktreePath}
      active={active}
      onTitleChange={setTitle}
    />
  );
}

/** Keeps file ownership fixed while new open requests update only the source location. */
export function FileTabPage({
  request,
  context,
  active,
  setTitle,
}: RightTabPageProps & { readonly request: Extract<RightTabRequest, { kind: "file" }> }) {
  useTranslation();
  const name = browserPathName(request.path);
  const fullPath = /^(\/|[a-z]:[\\/])/i.test(request.path)
    ? request.path
    : `${request.rootPath.replace(/[\\/]+$/, "")}/${request.path}`;
  useEffect(() => setTitle(name), [name, setTitle]);
  const openFileLink = useEventCallback(
    (target: string) => context.onOpenFileLink?.(target, request.path) ?? false,
  );
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
        <FileText className="size-4 shrink-0" aria-label={t("文件内容")} />
        <span className="min-w-0 truncate text-xs" title={fullPath} data-locale-skip>
          {fullPath}
        </span>
      </header>
      <ProjectFileContentView
        projectId={request.projectId}
        worktreePath={request.worktreePath}
        path={request.path}
        line={request.line}
        navigationId={request.navigationId}
        active={active}
        {...(context.onOpenFileLink ? { onFileLinkClick: openFileLink } : {})}
      />
    </>
  );
}

/** Polls only while visible; session-keyed mounting prevents old history/expanded details leaking across sessions. */
export function TraceTabPage({ context, active }: RightTabPageProps) {
  useTranslation();
  const traces = useSessionTraces(context.sessionId, active, context.isRunning);
  if (!active) return null;
  if (!context.sessionId)
    return (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        {t("选择会话后查看执行记录")}
      </p>
    );
  return (
    <TraceSidebar
      traces={traces.page?.traces ?? null}
      telemetry={traces.page?.telemetry ?? null}
      hasMore={Boolean(traces.page?.nextCursor)}
      loadingHistory={traces.loadingHistory}
      onLoadHistory={() => void traces.loadHistory()}
      loading={traces.loading}
      error={traces.error}
      onRefresh={traces.refresh}
    />
  );
}

/** Entity ownership and close protection remain in the planning feature. */
export function PlanTabPage({
  request,
  context,
  active,
  onClose,
  onComplete,
  registerCloseGuard,
  setTitle,
}: RightTabPageProps & { readonly request: Extract<RightTabRequest, { kind: "plan" }> }) {
  const planning = context.planning;
  const plan = planning.plans.find((item) => item.id === request.planId);
  return (
    <SessionPlanSidebar
      sessionId={request.sessionId}
      plan={plan ?? { id: request.planId }}
      executions={planning.executions}
      starting={planning.startingPlanId === request.planId}
      drafts={planning.drafts}
      disabled={planning.disabled}
      quoteDisabled={planning.quoteDisabled}
      onAddQuote={planning.onAddQuote}
      {...(context.onOpenFileLink ? { onFileLinkClick: context.onOpenFileLink } : {})}
      onTitleChange={setTitle}
      onSave={planning.onSave}
      onExecute={planning.onExecute}
      onClose={onClose}
      onExecuted={onComplete}
      registerCloseGuard={registerCloseGuard}
      active={active}
    />
  );
}

/** Immutable response edits are distinct from the current working-tree Git view. */
export function ResponseTabPage({
  request,
  context,
  active,
}: RightTabPageProps & { readonly request: Extract<RightTabRequest, { kind: "response" }> }) {
  return (
    <ResponseReviewSidebar
      key={`${request.changes.targetEntryId}:${request.path ?? ""}`}
      projectId={context.projectId}
      worktreePath={context.worktreePath}
      changes={request.changes}
      initialPath={request.path}
      active={active}
    />
  );
}
