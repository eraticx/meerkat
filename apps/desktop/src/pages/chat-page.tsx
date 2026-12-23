import { useEffect, useRef, useState } from "react";
import { AlertCircle, TriangleAlert, X } from "lucide-react";
import { useNavigate } from "react-router";

import type { Project, ResponseFileChangesData } from "@meerkat/protocol";

import { RightWorkspace } from "@/features/session/right-workspace/right-workspace";
import { useRightWorkspace } from "@/features/session/right-workspace/use-right-workspace";
import type { RightWorkspaceContext } from "@/features/session/right-workspace/types";
import { useImageCreation } from "@/features/image-generation/hooks/use-image-creation";
import { ImagePreviewDialog } from "@/features/image-generation/components/image-preview-dialog";
import { attachmentContentUrl } from "@/lib/api/attachments";
import {
  chatColumnWidths,
  MIN_NAV_WIDTH,
  MIN_PANEL_WIDTH,
} from "@/features/session/components/chat-layout";
import { SessionHeader } from "@/features/session/components/session-header";
import { CreateProjectDialog } from "@/features/project/components/create-project-dialog";
import { DeleteProjectDialog } from "@/features/project/components/delete-project-dialog";
import { EditProjectDialog } from "@/features/project/components/edit-project-dialog";
import { SessionComposer } from "@/features/session/components/composer/session-composer";
import { SessionMessages } from "@/features/session/components/conversation/session-messages";
import { RenameSessionDialog } from "@/features/session/components/session-panels";
import { ResizeDivider } from "@/features/session/components/resize-divider";
import { SessionSidebar } from "@/features/session/components/navigation/session-sidebar";
import { Button } from "@/components/ui/button";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { TerminalPanel } from "@/features/terminal/terminal-panel";
import { useTerminalWorkspace } from "@/features/terminal/terminal-workspace";
import { isLocalFileLinkTarget } from "@/lib/local-file-link";
import { resolveProjectFileLink } from "@/features/project/lib/project-file-link";
import { t } from "@/lib/i18n";
import { useEventCallback } from "@/hooks/use-event-callback";
import { useUiStore } from "@/features/session/state/ui-store";

interface ChatPageProps {
  readonly workspace: SessionWorkspace;
}

/**
 * 首页会话工作区页面，采用极简现代排版，对齐参考设计。
 */
export function ChatPage({ workspace }: ChatPageProps) {
  const creation = useImageCreation(workspace);
  const navigate = useNavigate();
  /** 打开视频项目工作台；仅切换路由，不改变当前会话的项目归属。 */
  const openVideoProject = (projectId: string) =>
    navigate(`/video-projects/${encodeURIComponent(projectId)}`);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(800);
  const sidebarWidth = useUiStore((state) => state.sidebarWidth);
  const rightPanelWidth = useUiStore((state) => state.rightPanelWidth);
  const setSidebarWidth = useUiStore((state) => state.setSidebarWidth);
  const setRightPanelWidth = useUiStore((state) => state.setRightPanelWidth);
  const view = workspace.view;
  const planActionsDisabled =
    workspace.isMutating ||
    creation.isSubmitting ||
    creation.imageMode ||
    Boolean(creation.uncertain) ||
    !view?.isConnected ||
    Boolean(view.isActive || view.steering.length || view.followUp.length);
  // 引用只依赖输入框是否可用；生成中的会话仍可为后续消息积累引用。
  const planQuoteDisabled =
    workspace.isLoading ||
    workspace.isMutating ||
    creation.isSubmitting ||
    creation.imageMode ||
    Boolean(creation.uncertain) ||
    Boolean(view?.pendingUiRequest?.method === "questionnaire" && view.questionnaireDraft);

  const rightContext: RightWorkspaceContext = {
    project: workspace.projects.find((project) => project.id === workspace.projectId) ?? null,
    projectId: workspace.projectId,
    worktreePath: workspace.worktreePath,
    sessionId: workspace.selectedSessionId,
    isRunning: view?.isActive ?? false,
    planning: {
      plans: view?.plans ?? [],
      executions: view?.planExecutions ?? [],
      drafts: workspace.planDrafts,
      startingPlanId: workspace.startingPlanId,
      disabled: planActionsDisabled,
      quoteDisabled: planQuoteDisabled,
      onAddQuote: workspace.addQuote,
      onSave: workspace.savePlan,
      onExecute: workspace.executePlan,
    },
  };
  const rightWorkspace = useRightWorkspace(rightContext);
  // 会话所属项目与工作树同时取自当前会话，避免切换时短暂展示上一项目的终端。
  const terminalProjectId = workspace.selectedSession
    ? workspace.selectedSession.projectId
    : workspace.projectId;
  const terminal = useTerminalWorkspace(
    workspace.projects.find((project) => project.id === terminalProjectId) ?? null,
    workspace.worktreePath,
  );
  const { navWidth, panelWidth, maxNavWidth, maxPanelWidth } = chatColumnWidths(
    layoutWidth,
    sidebarWidth,
    rightPanelWidth,
    rightWorkspace.visible,
  );

  useEffect(() => {
    const element = layoutRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setLayoutWidth(element.getBoundingClientRect().width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setPreviewImage(null);
  }, [workspace.selectedSessionId]);

  const handleCreateProject = () => setIsCreatingProject(true);

  const requestProjectDeletion = (projectId: string) => {
    if (workspace.isMutating) return;
    const project = workspace.projects.find(({ id }) => id === projectId);
    if (project) setProjectToDelete((current) => current ?? project);
  };

  /** 提交确认框中显示的项目 ID，并立即结束本次确认。 */
  const confirmProjectDeletion = () => {
    if (!projectToDelete || workspace.isMutating) return;
    const { id } = projectToDelete;
    setProjectToDelete(null);
    workspace.setError(null);
    void workspace.removeProject(id);
  };

  /** 在当前工作区打开 Markdown 文件链接；无效的本地目标同样阻止浏览器导航。 */
  const openFileLink = useEventCallback((target: string, sourcePath?: string): boolean => {
    if (!isLocalFileLinkTarget(target)) return false;
    const project = rightContext.project;
    if (!project) {
      workspace.setError(t("选择项目后查看文件内容"));
      return true;
    }
    const rootPath = workspace.worktreePath ?? project.rootPath;
    const link = resolveProjectFileLink(target, rootPath, project.additionalRootPaths, sourcePath);
    if (!link) {
      workspace.setError(t("文件链接无效或不在当前项目目录内。"));
      return true;
    }
    rightWorkspace.openTab({
      kind: "file",
      projectId: project.id,
      worktreePath: workspace.worktreePath,
      rootPath,
      path: link.path,
      line: link.line,
      navigationId: crypto.randomUUID(),
    });
    return true;
  });

  const lastExtensionError = view?.extensionErrors.at(-1);
  const lastExtensionNotice = view?.extensionNotices.at(-1);
  const openResponseReview = (changes: ResponseFileChangesData, path: string | null) => {
    if (workspace.selectedSessionId)
      rightWorkspace.openTab({
        kind: "response",
        sessionId: workspace.selectedSessionId,
        changes,
        path,
      });
  };

  return (
    <div
      ref={layoutRef}
      className="relative flex h-full min-h-[600px] min-w-[800px] overflow-hidden bg-background text-foreground"
    >
      <div className="flex shrink-0" style={{ width: navWidth }}>
        <SessionSidebar
          sessions={workspace.sessions}
          activeSessionIds={workspace.activeSessionIds}
          projects={workspace.projects}
          selectedSessionId={workspace.selectedSessionId}
          disabled={
            workspace.isLoading ||
            workspace.isMutating ||
            workspace.isSorting ||
            creation.isSubmitting
          }
          onReorderProjects={(ids) => void workspace.sortProjects(ids)}
          onReorderSessions={(projectId, ids) => void workspace.sortSessions(projectId, ids)}
          onSelect={workspace.selectSession}
          onNew={workspace.newSession}
          onRename={(id, name) => setRenameTarget({ id, name: name ?? "" })}
          onDelete={(id) => void workspace.remove(id)}
          onArchive={(id) => void workspace.archiveSession(id)}
          onPin={(id, pinned) => void workspace.pinSession(id, pinned)}
          onPinProject={(id, pinned) => void workspace.pinProject(id, pinned)}
          onArchiveProject={(id) => void workspace.archiveProject(id)}
          onCreateProject={handleCreateProject}
          onEditProject={setEditingProject}
          onDeleteProject={requestProjectDeletion}
          onOpenVideoProject={openVideoProject}
        />
      </div>
      <ResizeDivider
        label="调整会话导航宽度"
        value={navWidth}
        min={MIN_NAV_WIDTH}
        max={maxNavWidth}
        onResize={(clientX) => {
          const left = layoutRef.current?.getBoundingClientRect().left ?? 0;
          setSidebarWidth(Math.min(clientX - left, maxNavWidth));
        }}
        onCommit={() =>
          useUiStore.getState().persistSidebarWidth(useUiStore.getState().sidebarWidth)
        }
        onReset={() => useUiStore.getState().resetSidebarWidth()}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
          <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
            <SessionHeader
              workspace={workspace}
              terminalVisible={terminal?.group?.visible ?? false}
              onTerminalToggle={terminal?.toggle}
              rightWorkspaceVisible={rightWorkspace.visible}
              traceActive={
                rightWorkspace.visible &&
                rightWorkspace.tabs.find((tab) => tab.id === rightWorkspace.activeId)?.request
                  .kind === "trace"
              }
              onTraceOpen={() => rightWorkspace.openTab({ kind: "trace" })}
              onRightWorkspaceToggle={rightWorkspace.toggle}
            />

            {workspace.error || lastExtensionError ? (
              <div className="flex items-center gap-2 border-b border-destructive/20 bg-destructive/5 px-4 py-2 text-sm text-destructive">
                <AlertCircle className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 break-words">
                  {workspace.error ?? lastExtensionError?.error}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title="关闭"
                  aria-label="关闭"
                  onClick={() => {
                    workspace.setError(null);
                    if (workspace.selectedSessionId) {
                      workspace.clearExtensionErrors(workspace.selectedSessionId);
                    }
                  }}
                >
                  <X />
                </Button>
              </div>
            ) : null}

            {view?.titleGenerationError ? (
              <div className="flex items-center gap-2 border-b border-warning/25 bg-warning/10 px-4 py-2 text-sm text-warning">
                <TriangleAlert className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 break-words">{view.titleGenerationError}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title="关闭"
                  aria-label="关闭"
                  onClick={() => {
                    if (workspace.selectedSessionId) {
                      void workspace.clearTitleError(workspace.selectedSessionId);
                    }
                  }}
                >
                  <X />
                </Button>
              </div>
            ) : null}

            {lastExtensionNotice ? (
              <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2 text-sm">
                <AlertCircle className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 break-words">{lastExtensionNotice.message}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title="关闭"
                  aria-label="关闭通知"
                  onClick={() => {
                    if (workspace.selectedSessionId) {
                      workspace.clearExtensionNotice(
                        workspace.selectedSessionId,
                        lastExtensionNotice.id,
                      );
                    }
                  }}
                >
                  <X />
                </Button>
              </div>
            ) : null}

            <SessionMessages
              key={workspace.conversationViewKey}
              workspace={workspace}
              creation={creation}
              imageRequests={view?.imageRequests ?? []}
              onPreviewImage={setPreviewImage}
              plans={view?.plans ?? []}
              currentPlanId={view?.currentPlanId ?? null}
              planActionsDisabled={planActionsDisabled}
              onOpenPlan={(planId) => {
                if (workspace.selectedSessionId)
                  rightWorkspace.openTab({
                    kind: "plan",
                    sessionId: workspace.selectedSessionId,
                    planId,
                  });
              }}
              entries={view?.entries ?? []}
              leafId={view?.leafId ?? null}
              leadingContinuation={view?.leadingContinuation ?? null}
              streamingMessage={view?.streamingMessage ?? null}
              optimisticUserMessages={workspace.pendingUserMessages}
              tools={view?.tools ?? {}}
              isLoading={workspace.isLoadingSession || (workspace.isLoading && !view?.hasSnapshot)}
              hasOlderHistory={Boolean(view?.historyCursor)}
              isLoadingHistory={workspace.isLoadingHistory}
              onLoadHistory={workspace.loadHistory}
              isActive={view?.isActive ?? false}
              isMutating={
                workspace.isMutating || creation.isSubmitting || Boolean(creation.uncertain)
              }
              isContinuing={workspace.isContinuing}
              onContinue={workspace.continueResponse}
              onCopyResponse={workspace.copyResponse}
              onAddQuote={workspace.addQuote}
              onOpenFileChanges={openResponseReview}
              onFileLinkClick={openFileLink}
              editingEntryId={workspace.editingEntryId}
              editDraft={workspace.editDraft}
              editQuotes={workspace.editQuotes}
              onStartEditing={workspace.startEditingMessage}
              onEditDraftChange={workspace.setEditDraft}
              onEditQuotesChange={workspace.setEditQuotes}
              onCancelEditing={workspace.cancelEditingMessage}
              onSubmitEditing={() => {
                const state = view?.imageRequests.find(
                  (request) => request.userEntryId === workspace.editingEntryId,
                );
                if (!state) {
                  void workspace.submitEditedMessage();
                  return;
                }
                const epoch = workspace.getNavigationEpoch();
                void creation.replaceMessage(state, workspace.editDraft.trim()).then((accepted) => {
                  if (accepted && workspace.getNavigationEpoch() === epoch)
                    workspace.cancelEditingMessage();
                });
              }}
            />

            <SessionComposer workspace={workspace} creation={creation} />
          </main>

          {rightWorkspace.visible ? (
            <ResizeDivider
              label="调整右侧边栏宽度"
              value={panelWidth}
              min={MIN_PANEL_WIDTH}
              max={maxPanelWidth}
              onResize={(clientX) => {
                const right = layoutRef.current?.getBoundingClientRect().right ?? layoutWidth;
                setRightPanelWidth(Math.min(right - clientX, maxPanelWidth));
              }}
              onCommit={() =>
                useUiStore.getState().persistRightPanelWidth(useUiStore.getState().rightPanelWidth)
              }
              onReset={() => useUiStore.getState().resetRightPanelWidth()}
            />
          ) : null}
          <RightWorkspace
            controller={rightWorkspace}
            context={{ ...rightContext, onOpenFileLink: openFileLink }}
            width={panelWidth}
          />
        </div>
        {terminal && <TerminalPanel workspace={terminal} />}
      </div>

      <ImagePreviewDialog
        image={
          previewImage
            ? {
                src: attachmentContentUrl(previewImage, workspace.selectedSessionId),
                alt: "生成原图",
              }
            : null
        }
        onClose={() => setPreviewImage(null)}
      />
      {renameTarget ? (
        <RenameSessionDialog
          initial={renameTarget.name}
          onCancel={() => setRenameTarget(null)}
          onSubmit={(name) => {
            void workspace.rename(renameTarget.id, name);
            setRenameTarget(null);
          }}
        />
      ) : null}

      <DeleteProjectDialog
        project={projectToDelete}
        onCancel={() => setProjectToDelete(null)}
        onConfirm={confirmProjectDeletion}
      />

      {editingProject ? (
        <EditProjectDialog
          key={editingProject.id}
          project={editingProject}
          isActive={workspace.sessions.some(
            (session) =>
              session.projectId === editingProject.id &&
              workspace.activeSessionIds.has(session.sessionId),
          )}
          onClose={() => setEditingProject(null)}
          onUpdated={(project) => {
            workspace.applyProjectUpdate(project);
            setEditingProject(null);
          }}
        />
      ) : null}

      {isCreatingProject ? (
        <CreateProjectDialog
          onClose={() => setIsCreatingProject(false)}
          onCreated={(project) => {
            setIsCreatingProject(false);
            // 视频项目直接进入工作台；返回首页时会重新加载项目列表。
            if (project.type === "video") openVideoProject(project.id);
            else workspace.addProject(project);
          }}
        />
      ) : null}
    </div>
  );
}
