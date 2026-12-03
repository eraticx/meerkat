import { Menu } from "@base-ui/react/menu";
import { useCallback, useEffect, useState } from "react";
import { Folder, LoaderCircle, MoreHorizontal, Trash2 } from "lucide-react";

import { deleteSession, listSessions, updateSession } from "@meerkat/local-client";
import type { Project, Session } from "@meerkat/protocol";

import { SettingsSidebar } from "@/features/settings/components/settings-sidebar";
import { Button } from "@/components/ui/button";
import { listProjects, deleteProject, setProjectArchived } from "@/features/project/api/projects";
import { formatDate, t, useLocaleStore } from "@/lib/i18n";

const usesMacOsTitleBarOverlay = navigator.userAgent.includes("Macintosh");

/** 管理已归档项目、对话和图片创作；删除项目不会删除本地源码文件。 */
export function ArchivedSettingsPage() {
  useLocaleStore((state) => state.locale);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [nextProjects, nextSessions] = await Promise.all([listProjects(), listSessions()]);
    setProjects(nextProjects);
    setSessions(nextSessions);
  }, []);

  useEffect(() => {
    let disposed = false;
    void Promise.all([listProjects(), listSessions()])
      .then(([nextProjects, nextSessions]) => {
        if (!disposed) {
          setProjects(nextProjects);
          setSessions(nextSessions);
        }
      })
      .catch(() => {
        if (!disposed) setError(t("归档操作失败，请稍后重试。"));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, []);

  const archivedProjects = projects.filter((project) => project.archived);
  const archivedProjectIds = new Set(archivedProjects.map((project) => project.id));
  const archivedSessions = sessions.filter(
    (session) =>
      session.archived || (session.projectId && archivedProjectIds.has(session.projectId)),
  );
  const standaloneSessions = archivedSessions.filter((session) => session.projectId === null);
  const projectGroups = projects
    .map((project) => ({
      project,
      sessions: archivedSessions.filter((session) => session.projectId === project.id),
    }))
    .filter(({ project, sessions: groupSessions }) => project.archived || groupSessions.length > 0);

  const perform = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch {
      setError(t("归档操作失败，请稍后重试。"));
    } finally {
      try {
        await refresh();
      } catch {
        setError(t("归档操作失败，请稍后重试。"));
      }
      setBusy(false);
    }
  };

  const restoreSession = (session: Session) => {
    void perform(async () => {
      if (session.projectId && archivedProjectIds.has(session.projectId))
        await setProjectArchived(session.projectId, false);
      if (session.archived) await updateSession(session.sessionId, { archived: false });
    });
  };

  const removeArchivedSession = (sessionId: string) => {
    if (window.confirm(t("确定删除这条对话吗？此操作无法撤销。")))
      void perform(() => deleteSession(sessionId));
  };

  const removeProject = async (projectId: string) => {
    for (const session of sessions.filter((item) => item.projectId === projectId)) {
      await deleteSession(session.sessionId);
    }
    await deleteProject(projectId);
  };

  return (
    <div
      className="flex h-full min-h-[600px] min-w-[800px] overflow-hidden bg-background text-foreground"
      data-macos-titlebar={usesMacOsTitleBarOverlay ? "" : undefined}
    >
      <SettingsSidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <header
          className="titlebar-header flex h-14 shrink-0 items-center justify-between px-4"
          data-tauri-drag-region
        >
          <h1 className="text-sm font-medium">{t("已归档会话")}</h1>
          {!loading && (archivedProjects.length > 0 || archivedSessions.length > 0) ? (
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => {
                if (
                  !window.confirm(
                    t(
                      "确定删除全部已归档对话和项目吗？已归档项目下的全部对话也会被删除，此操作无法撤销。",
                    ),
                  )
                )
                  return;
                void perform(async () => {
                  for (const session of archivedSessions) {
                    await deleteSession(session.sessionId);
                  }
                  for (const project of archivedProjects) {
                    await deleteProject(project.id);
                  }
                });
              }}
            >
              <Trash2 className="size-4" />
              {t("全部删除")}
            </Button>
          ) : null}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
          <div className="mx-auto max-w-5xl">
            {error ? (
              <p role="alert" className="py-3 text-sm text-destructive">
                {error}
              </p>
            ) : null}
            {loading ? (
              <div className="flex justify-center py-12 text-muted-foreground">
                <LoaderCircle className="size-5 animate-spin" aria-label={t("加载设置")} />
              </div>
            ) : (
              <>
                {standaloneSessions.length > 0 ? (
                  <section className="py-6">
                    <div className="mb-3 flex min-h-9 items-center gap-3">
                      <Folder className="size-5 shrink-0 text-foreground/80" />
                      <h2 className="min-w-0 flex-1 truncate text-base font-medium">
                        {t("无项目")}
                      </h2>
                      <span className="text-sm text-muted-foreground">
                        {t("{count} 条对话", { count: standaloneSessions.length })}
                      </span>
                    </div>
                    <div className="overflow-hidden rounded-md border border-border/80">
                      {standaloneSessions.map((session) => (
                        <ArchivedSessionRow
                          key={session.sessionId}
                          session={session}
                          busy={busy}
                          onRestore={() => restoreSession(session)}
                          onDelete={() => removeArchivedSession(session.sessionId)}
                        />
                      ))}
                    </div>
                  </section>
                ) : null}
                {projectGroups.map(({ project, sessions: groupSessions }) => (
                  <section key={project.id} className="py-6">
                    <div className="mb-3 flex min-h-9 items-center gap-3">
                      <Folder className="size-5 shrink-0 text-foreground/80" />
                      <h2 className="min-w-0 flex-1 truncate text-base font-medium">
                        {project.name}
                      </h2>
                      <span className="text-sm text-muted-foreground">
                        {t("{count} 条对话", { count: groupSessions.length })}
                      </span>
                      {project.archived ? (
                        <Menu.Root modal={false} disabled={busy}>
                          <Menu.Trigger
                            type="button"
                            disabled={busy}
                            aria-label={`${t("项目菜单")} ${project.name}`}
                            className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 data-popup-open:bg-muted"
                          >
                            <MoreHorizontal className="size-4" />
                          </Menu.Trigger>
                          <Menu.Portal>
                            <Menu.Positioner
                              side="bottom"
                              align="end"
                              sideOffset={6}
                              className="z-50 outline-hidden"
                            >
                              <Menu.Popup className="w-36 rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md outline-none">
                                <Menu.Item
                                  label={t("取消归档项目")}
                                  onClick={() =>
                                    void perform(async () => {
                                      await setProjectArchived(project.id, false);
                                    })
                                  }
                                  className="flex w-full cursor-default items-center rounded-sm px-2 py-1.5 outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                                >
                                  {t("取消归档项目")}
                                </Menu.Item>
                                <Menu.Item
                                  label={t("删除项目")}
                                  onClick={() => {
                                    if (
                                      window.confirm(
                                        t(
                                          "确定删除该项目及其全部对话吗？本地代码文件不会被删除，此操作无法撤销。",
                                        ),
                                      )
                                    )
                                      void perform(() => removeProject(project.id));
                                  }}
                                  className="flex w-full cursor-default items-center rounded-sm px-2 py-1.5 text-destructive outline-none data-highlighted:bg-destructive/10"
                                >
                                  {t("删除项目")}
                                </Menu.Item>
                              </Menu.Popup>
                            </Menu.Positioner>
                          </Menu.Portal>
                        </Menu.Root>
                      ) : null}
                    </div>
                    <div className="overflow-hidden rounded-md border border-border/80">
                      {groupSessions.length === 0 ? (
                        <p className="px-4 py-5 text-sm text-muted-foreground">
                          {t("暂无已归档对话")}
                        </p>
                      ) : (
                        groupSessions.map((session) => (
                          <ArchivedSessionRow
                            key={session.sessionId}
                            session={session}
                            busy={busy}
                            onRestore={() => restoreSession(session)}
                            onDelete={() => removeArchivedSession(session.sessionId)}
                          />
                        ))
                      )}
                    </div>
                  </section>
                ))}
                {standaloneSessions.length === 0 && projectGroups.length === 0 ? (
                  <p className="py-6 text-sm text-muted-foreground">{t("暂无已归档对话")}</p>
                ) : null}
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

/** Renders one archived conversation with the same actions in every group. */
function ArchivedSessionRow({
  session,
  busy,
  onRestore,
  onDelete,
}: {
  readonly session: Session;
  readonly busy: boolean;
  readonly onRestore: () => void;
  readonly onDelete: () => void;
}) {
  const name = session.name ?? t("未命名会话");
  return (
    <div className="flex min-h-20 items-center gap-3 border-b border-border/70 px-4 py-3 last:border-b-0">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{name}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {formatDate(session.updatedAt, {
            year: "numeric",
            month: "long",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          })}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        title={t("删除")}
        aria-label={`${t("删除")} ${name}`}
        className="text-muted-foreground hover:text-destructive"
        disabled={busy}
        onClick={onDelete}
      >
        <Trash2 />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className="h-8 rounded-md px-3"
        disabled={busy}
        onClick={onRestore}
      >
        {t("取消归档")}
      </Button>
    </div>
  );
}
