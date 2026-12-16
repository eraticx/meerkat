import { useState, useMemo, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import {
  Archive,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Folder,
  FolderOpen,
  FolderPlus,
  Pin,
  Plus,
  Search,
  Settings,
} from "lucide-react";
import { Link } from "react-router";

import { SidebarAppUpdateButton } from "./sidebar-app-update-button";
import { ProjectActionMenu } from "./sidebar-project-menu";
import { SidebarSessionItem } from "./sidebar-session-item";
import { SidebarTooltip } from "@/features/session/components/navigation/sidebar-tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useSidebarDragSort } from "@/features/session/hooks/use-sidebar-drag-sort";
import { useSidebarUnpinReveal } from "@/features/session/hooks/use-sidebar-unpin-reveal";
import { useTranslation } from "@/lib/i18n";
import type { Project, Session } from "@meerkat/protocol";

interface SessionSidebarProps {
  readonly sessions: readonly Session[];
  /** 正在运行的会话 ID，供各分组会话项共享同一状态展示。 */
  readonly activeSessionIds: ReadonlySet<string>;
  readonly projects: readonly Project[];
  readonly selectedSessionId: string | null;
  readonly disabled: boolean;
  readonly onSelect: (sessionId: string) => void;
  readonly onNew: (projectId?: string | null) => void;
  readonly onRename: (sessionId: string, currentName: string | null) => void;
  readonly onDelete: (sessionId: string) => void;
  readonly onArchive: (sessionId: string) => void;
  /** 保存全局置顶状态，保留会话归属及原分组的手动顺序。 */
  readonly onPin: (sessionId: string, pinned: boolean) => void;
  readonly onPinProject: (projectId: string, pinned: boolean) => void;
  /** 仅提交可见条目的顺序，保存层负责保留隐藏项的槽位。 */
  readonly onReorderProjects: (projectIds: readonly string[]) => void;
  readonly onReorderSessions: (projectId: string | null, sessionIds: readonly string[]) => void;
  readonly onCreateProject?: () => void;
  /** 编辑项目显示名称；日常项目还支持调整主要目录和附加目录。 */
  readonly onEditProject?: (project: Project) => void;
  readonly onArchiveProject?: (projectId: string) => void;
  readonly onDeleteProject?: (projectId: string) => void;
  /** 打开视频项目分镜工作台；未提供时视频项目入口禁用。 */
  readonly onOpenVideoProject?: (projectId: string) => void;
}

const COLLAPSED_SESSION_LIMIT = 5;

/**
 * 桌面端侧栏集中展示置顶会话；普通会话保留项目归属与手动排序，取消置顶后按需定位。
 */
export function SessionSidebar({
  sessions,
  activeSessionIds,
  projects,
  selectedSessionId,
  disabled,
  onSelect,
  onNew,
  onRename,
  onDelete,
  onArchive,
  onPin,
  onPinProject,
  onReorderProjects,
  onReorderSessions,
  onCreateProject,
  onEditProject,
  onArchiveProject,
  onDeleteProject,
  onOpenVideoProject,
}: SessionSidebarProps) {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [isConversationsExpanded, setIsConversationsExpanded] = useState(true);
  const [showAllForProject, setShowAllForProject] = useState<Record<string, boolean>>({});
  const searching = searchQuery.trim().length > 0;
  const structureKey = JSON.stringify([
    projects.map(({ id, archived, pinned }) => [id, archived, pinned]),
    sessions.map(({ sessionId, projectId, archived, pinned }) => [
      sessionId,
      projectId,
      archived,
      pinned,
    ]),
    expandedProjects,
    isConversationsExpanded,
    showAllForProject,
    searchQuery.trim(),
  ]);
  const { viewportRef, onPointerDown, onClickCapture, preview } = useSidebarDragSort({
    disabled,
    searching,
    structureKey,
    onReorderProjects,
    onReorderSessions,
  });

  // 默认展开所有项目
  useEffect(() => {
    const initial: Record<string, boolean> = {};
    for (const project of projects) {
      if (expandedProjects[project.id] === undefined) {
        initial[project.id] = true;
      }
    }
    if (Object.keys(initial).length > 0) {
      setExpandedProjects((prev) => ({ ...initial, ...prev }));
    }
  }, [projects]);

  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );

  // 两类列表共用归档与标题过滤；项目归档不会修改子会话状态，须同时检查项目。
  const filteredSessions = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return sessions.filter((session) => {
      if (session.archived) return false;
      if (session.projectId !== null) {
        const project = projectsById.get(session.projectId);
        if (!project || project.archived) return false;
      }
      return !query || (session.name ?? "未命名会话").toLowerCase().includes(query);
    });
  }, [sessions, projectsById, searchQuery]);

  // 置顶区顺序独立于活跃时间及原分组排序，不写入第二份会话状态。
  const pinnedSessions = useMemo(
    () =>
      filteredSessions
        .filter((session) => session.pinned)
        .sort(
          (a, b) =>
            Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
            (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0),
        ),
    [filteredSessions],
  );
  const ordinarySessions = useMemo(
    () => filteredSessions.filter((session) => !session.pinned),
    [filteredSessions],
  );
  const standaloneSessions = useMemo(
    () => ordinarySessions.filter((session) => session.projectId === null),
    [ordinarySessions],
  );

  // 定位 Hook 只要求展开目标分组；普通展开与手动收起继续由侧栏维护。
  const revealSessionGroup = useCallback((projectId: string | null, showAll: boolean) => {
    if (projectId === null) {
      setIsConversationsExpanded(true);
      return;
    }
    setExpandedProjects((current) =>
      current[projectId] ? current : { ...current, [projectId]: true },
    );
    if (showAll) {
      setShowAllForProject((current) =>
        current[projectId] ? current : { ...current, [projectId]: true },
      );
    }
  }, []);
  useSidebarUnpinReveal({
    sessions,
    ordinarySessions,
    selectedSessionId,
    viewportRef,
    structureKey,
    collapsedSessionLimit: COLLAPSED_SESSION_LIMIT,
    onReveal: revealSessionGroup,
  });

  return (
    <aside className="flex w-full min-w-0 flex-col border-r border-sidebar-border bg-sidebar select-none">
      {/* 为原生窗口按钮留出顶部拖拽区。 */}
      <div
        className="titlebar-header flex h-12 shrink-0 items-center px-4"
        data-tauri-drag-region
      />

      {/* 搜索框 */}
      <div className="px-3 pb-3">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground/70" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索"
            className="h-9 w-full rounded-md border border-border/50 bg-muted/40 pl-8 pr-2.5 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-ring/50 focus:bg-background"
          />
        </div>
      </div>

      {/* 中部可滚动会话树；拖拽排序与取消置顶定位都需要真实视口节点。 */}
      <ScrollArea
        className={`min-h-0 flex-1 ${preview ? "cursor-grabbing" : ""}`}
        viewportRef={viewportRef}
        viewportProps={{ onPointerDown, onClickCapture }}
        contentClassName="space-y-5 px-2 pb-3"
      >
        {pinnedSessions.length > 0 ? (
          <section aria-label={t("置顶会话")}>
            <h2 className="flex h-8 items-center px-2 text-sm font-medium text-muted-foreground/80">
              {t("置顶会话")}
            </h2>
            <div className="mt-1 space-y-0.5">
              {pinnedSessions.map((session) => (
                <SidebarSessionItem
                  key={session.sessionId}
                  session={session}
                  sourceLabel={projectsById.get(session.projectId ?? "")?.name ?? t("独立对话")}
                  isSelected={selectedSessionId === session.sessionId}
                  isRunning={activeSessionIds.has(session.sessionId)}
                  disabled={disabled}
                  onSelect={onSelect}
                  onRename={onRename}
                  onDelete={onDelete}
                  onArchive={onArchive}
                  onPin={onPin}
                />
              ))}
            </div>
          </section>
        ) : null}

        {/* 项目分组 */}
        <section>
          <div className="flex h-8 items-center justify-between px-2 text-sm font-medium text-muted-foreground/80">
            <span>项目</span>
            {onCreateProject ? (
              <button
                type="button"
                title="新建项目"
                aria-label="新建项目"
                disabled={disabled}
                onClick={onCreateProject}
                className="flex size-6 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground"
              >
                <FolderPlus className="size-4" />
              </button>
            ) : null}
          </div>

          <div className="mt-1 space-y-0.5">
            {projects
              .filter((project) => !project.archived)
              .sort((a, b) => Number(b.pinned) - Number(a.pinned))
              .map((project) => {
                const projectSessions = ordinarySessions.filter((s) => s.projectId === project.id);
                const isVideoProject = project.type === "video";
                // 视频项目仅作为工作台入口，不展开会话列表。
                const isExpanded = !isVideoProject && (expandedProjects[project.id] ?? true);
                const isShowAll = showAllForProject[project.id] ?? false;
                const visibleSessions = isShowAll
                  ? projectSessions
                  : projectSessions.slice(0, COLLAPSED_SESSION_LIMIT);
                const remainingCount = projectSessions.length - COLLAPSED_SESSION_LIMIT;
                const sessionListId = `project-${project.id}-sessions`;
                const toggleExpanded = () =>
                  setExpandedProjects((prev) => ({ ...prev, [project.id]: !isExpanded }));

                return (
                  <div
                    key={project.id}
                    data-sidebar-sort-id={project.id}
                    data-sidebar-sort-kind="project"
                    data-sidebar-sort-group="projects"
                    data-sidebar-sort-pinned={project.pinned}
                    className={
                      preview?.kind === "project" && preview.id === project.id
                        ? "opacity-40"
                        : undefined
                    }
                  >
                    {/* 项目主标题项 */}
                    <div className="group flex h-8 items-center rounded-md px-2 text-sidebar-foreground hover:bg-sidebar-accent/50">
                      <button
                        type="button"
                        {...(isVideoProject
                          ? {}
                          : { "aria-expanded": isExpanded, "aria-controls": sessionListId })}
                        disabled={isVideoProject && !onOpenVideoProject}
                        data-sidebar-drag-handle={disabled ? undefined : ""}
                        title={isVideoProject ? "打开分镜工作台，按住拖动排序" : "按住拖动排序"}
                        onClick={() =>
                          isVideoProject ? onOpenVideoProject?.(project.id) : toggleExpanded()
                        }
                        className={`flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium ${disabled ? "" : "cursor-grab active:cursor-grabbing"}`}
                      >
                        <span className="relative size-4 shrink-0 text-muted-foreground/80">
                          <Folder
                            aria-hidden="true"
                            className={`absolute inset-0 size-4 transition-[opacity,transform] duration-150 motion-reduce:transition-none ${
                              isExpanded ? "scale-90 opacity-0" : "scale-100 opacity-100"
                            }`}
                          />
                          <FolderOpen
                            aria-hidden="true"
                            className={`absolute inset-0 size-4 transition-[opacity,transform] duration-150 motion-reduce:transition-none ${
                              isExpanded ? "scale-100 opacity-100" : "scale-90 opacity-0"
                            }`}
                          />
                        </span>
                        <span className="truncate">{project.name}</span>
                        {project.pinned ? (
                          <Pin
                            role="img"
                            aria-label="已置顶"
                            className="size-3 shrink-0 text-muted-foreground/70"
                          />
                        ) : null}
                        {project.type === "video" ? (
                          <Clapperboard
                            role="img"
                            aria-label="视频创作项目"
                            className="size-3.5 shrink-0 text-muted-foreground/70"
                          />
                        ) : null}
                      </button>

                      <div className="flex items-center gap-0.5">
                        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 has-data-[popup-open]:opacity-100">
                          {onArchiveProject ? (
                            <SidebarTooltip
                              label="归档项目"
                              trigger={
                                <button
                                  type="button"
                                  aria-label={`归档项目 ${project.name}`}
                                  disabled={disabled}
                                  onClick={() => onArchiveProject(project.id)}
                                  className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
                                >
                                  <Archive className="size-3.5" />
                                </button>
                              }
                            />
                          ) : null}
                          <ProjectActionMenu
                            projectName={project.name}
                            disabled={disabled}
                            pinned={project.pinned}
                            onPin={() => onPinProject(project.id, !project.pinned)}
                            onEdit={onEditProject ? () => onEditProject(project) : undefined}
                            onDelete={
                              onDeleteProject ? () => onDeleteProject(project.id) : undefined
                            }
                          />
                        </div>
                        <button
                          type="button"
                          title={isVideoProject ? "进入项目" : "在此项目下新建对话"}
                          aria-label={isVideoProject ? "进入项目" : "新建对话"}
                          disabled={disabled || (isVideoProject && !onOpenVideoProject)}
                          onClick={() =>
                            isVideoProject ? onOpenVideoProject?.(project.id) : onNew(project.id)
                          }
                          className={`flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground ${isVideoProject ? "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" : ""}`}
                        >
                          {isVideoProject ? (
                            <ArrowRight className="size-3.5" />
                          ) : (
                            <Plus className="size-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* 该项目下的会话列表 */}
                    {isExpanded && visibleSessions.length > 0 ? (
                      <div id={sessionListId} className="mt-1 space-y-0.5">
                        {visibleSessions.map((session) => (
                          <SidebarSessionItem
                            key={session.sessionId}
                            session={session}
                            isSelected={selectedSessionId === session.sessionId}
                            isRunning={activeSessionIds.has(session.sessionId)}
                            disabled={disabled}
                            dragDisabled={disabled || searching}
                            isDragging={
                              preview?.kind === "session" && preview.id === session.sessionId
                            }
                            onSelect={onSelect}
                            onRename={onRename}
                            onDelete={onDelete}
                            onArchive={onArchive}
                            onPin={onPin}
                            nested
                          />
                        ))}

                        {/* 折叠/展开其余对话指示器 */}
                        {!isShowAll && remainingCount > 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              setShowAllForProject((prev) => ({ ...prev, [project.id]: true }))
                            }
                            className="flex h-8 w-full items-center pl-8 pr-2 text-left text-sm text-muted-foreground/70 hover:text-foreground"
                          >
                            <span>{t("展开显示（{count} 条）", { count: remainingCount })}</span>
                          </button>
                        ) : null}

                        {isShowAll && remainingCount > 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              setShowAllForProject((prev) => ({ ...prev, [project.id]: false }))
                            }
                            className="flex h-8 w-full items-center pl-8 pr-2 text-left text-sm text-muted-foreground/70 hover:text-foreground"
                          >
                            <span>收起显示</span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
          </div>
        </section>

        {/* 独立对话分组 */}
        <section>
          <div className="flex h-8 items-center justify-between px-2 text-sm font-medium text-muted-foreground/80">
            <button
              type="button"
              onClick={() => setIsConversationsExpanded((prev) => !prev)}
              className="flex items-center gap-1.5 hover:text-foreground"
            >
              {isConversationsExpanded ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
              <span>对话</span>
            </button>
            <button
              type="button"
              title="新建独立会话"
              aria-label="新建独立会话"
              disabled={disabled}
              onClick={() => onNew(null)}
              className="flex size-6 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground"
            >
              <Plus className="size-4" />
            </button>
          </div>

          {isConversationsExpanded ? (
            <div className="mt-1 space-y-0.5">
              {standaloneSessions.map((session) => (
                <SidebarSessionItem
                  key={session.sessionId}
                  session={session}
                  isSelected={selectedSessionId === session.sessionId}
                  isRunning={activeSessionIds.has(session.sessionId)}
                  disabled={disabled}
                  dragDisabled={disabled || searching}
                  isDragging={preview?.kind === "session" && preview.id === session.sessionId}
                  onSelect={onSelect}
                  onRename={onRename}
                  onDelete={onDelete}
                  onArchive={onArchive}
                  onPin={onPin}
                />
              ))}
              {standaloneSessions.length === 0 ? (
                <p className="px-2 py-1.5 text-sm text-muted-foreground/60">
                  {t(
                    searching
                      ? "无匹配对话"
                      : pinnedSessions.some((session) => session.projectId === null)
                        ? "暂无未置顶的独立对话"
                        : "暂无独立对话",
                  )}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      </ScrollArea>

      {preview
        ? createPortal(
            <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[100]">
              {preview.indicator ? (
                <div className="absolute h-0.5 rounded-full bg-ring" style={preview.indicator} />
              ) : null}
              <div
                className="absolute w-60 truncate rounded-md border border-border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg"
                style={{
                  left: Math.max(8, Math.min(preview.x + 12, window.innerWidth - 248)),
                  top: Math.max(8, Math.min(preview.y + 12, window.innerHeight - 44)),
                }}
              >
                {preview.label}
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* 底部固定设置项与更新入口 */}
      <div className="flex items-center gap-1 border-t border-sidebar-border p-2">
        <Link
          to="/settings"
          className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-sm font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
        >
          <Settings className="size-4 shrink-0" />
          <span className="truncate">设置</span>
        </Link>
        <SidebarAppUpdateButton />
      </div>
    </aside>
  );
}
