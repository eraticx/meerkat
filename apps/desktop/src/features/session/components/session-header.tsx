import { useEffect, useState } from "react";
import { Activity, PanelRight, SquareTerminal } from "lucide-react";
import type { SessionWorkspace } from "@/features/session/hooks/use-session-workspace";
import { ContextUsagePopover } from "@/features/session/components/composer/context-usage-popover";
import { t, useTranslation } from "@/lib/i18n";
import { SessionTaskMenu } from "./planning/session-task-menu";

/** 顶部导航栏包含标题编辑、上下文用量及工作区面板入口。 */
export function SessionHeader({
  workspace,
  rightWorkspaceVisible,
  traceActive,
  terminalVisible,
  onTerminalToggle,
  onTraceOpen,
  onRightWorkspaceToggle,
}: {
  readonly workspace: SessionWorkspace;
  readonly rightWorkspaceVisible: boolean;
  readonly traceActive: boolean;
  readonly terminalVisible: boolean;
  readonly onTerminalToggle: (() => void) | undefined;
  readonly onTraceOpen: () => void;
  readonly onRightWorkspaceToggle: () => void;
}) {
  useTranslation();
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const contextLength = workspace.modelProviders
    .find(({ id }) => id === workspace.modelSelection?.providerId)
    ?.models.find(({ id }) => id === workspace.modelSelection?.modelId)?.contextLength;
  const title = workspace.view?.extensionTitle ?? workspace.selectedSession?.name ?? "未命名会话";
  const isEditingTitle =
    editingSessionId !== null && editingSessionId === workspace.selectedSessionId;
  useEffect(() => setEditingSessionId(null), [workspace.selectedSessionId]);
  const startEditingTitle = () => {
    if (!workspace.selectedSessionId || workspace.isMutating) return;
    setTitleDraft(title);
    setEditingSessionId(workspace.selectedSessionId);
  };
  const saveTitle = () => {
    const sessionId = editingSessionId;
    const name = titleDraft.trim();
    const currentName = workspace.sessions.find((session) => session.sessionId === sessionId)?.name;
    setEditingSessionId(null);
    if (!sessionId || !name || name === currentName) return;
    void workspace.rename(sessionId, name);
  };
  return (
    <header
      className="flex h-12 shrink-0 items-center justify-between border-b border-border/50 px-4 select-none"
      data-tauri-drag-region
    >
      <div className="flex items-center gap-2 min-w-0 max-w-[65%]">
        {isEditingTitle ? (
          <input
            autoFocus
            aria-label="会话标题"
            maxLength={100}
            value={titleDraft}
            onBlur={saveTitle}
            onChange={(event) => setTitleDraft(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setEditingSessionId(null);
              }
            }}
            className="h-7 w-64 max-w-full rounded-md border border-border bg-background px-2 text-sm font-semibold text-foreground outline-none select-text focus-visible:border-ring"
          />
        ) : (
          <h1 className="min-w-0 truncate text-sm font-semibold text-foreground">
            {workspace.selectedSessionId ? (
              <button
                type="button"
                title="编辑会话标题"
                disabled={workspace.isMutating}
                onClick={startEditingTitle}
                className="max-w-full truncate rounded px-1 py-0.5 text-left hover:bg-muted disabled:cursor-default disabled:hover:bg-transparent"
              >
                {title}
              </button>
            ) : (
              title
            )}
          </h1>
        )}
      </div>
      <div className="flex items-center gap-2 text-muted-foreground">
        <SessionTaskMenu key={workspace.selectedSessionId ?? "new-session"} workspace={workspace} />
        <ContextUsagePopover
          view={workspace.view}
          contextLength={contextLength}
          disabled={!workspace.selectedSessionId}
        />
        <button
          type="button"
          title={t("执行记录")}
          aria-label={t("执行记录")}
          aria-pressed={traceActive}
          disabled={!workspace.selectedSessionId}
          onClick={onTraceOpen}
          className={`flex size-7 items-center justify-center rounded-md hover:bg-muted hover:text-foreground transition-colors ${traceActive ? "bg-muted text-foreground" : "text-muted-foreground"}`}
        >
          <Activity className="size-4" />
        </button>
        {onTerminalToggle && (
          <button
            type="button"
            title={`${t(terminalVisible ? "收起终端" : "打开终端")} (Ctrl + \`)`}
            aria-label={t(terminalVisible ? "收起终端" : "打开终端")}
            aria-pressed={terminalVisible}
            onClick={onTerminalToggle}
            className="flex size-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
          >
            <SquareTerminal className="size-4" />
          </button>
        )}
        <button
          type="button"
          id="right-workspace-toggle"
          title={t(rightWorkspaceVisible ? "收起右侧栏" : "打开右侧工作区")}
          aria-label={t(rightWorkspaceVisible ? "收起右侧栏" : "打开右侧工作区")}
          aria-pressed={rightWorkspaceVisible}
          onClick={onRightWorkspaceToggle}
          className={`flex size-7 items-center justify-center rounded-md hover:bg-muted hover:text-foreground transition-colors ${rightWorkspaceVisible ? "bg-muted text-foreground" : "text-muted-foreground"}`}
        >
          <PanelRight className="size-4" />
        </button>
      </div>
    </header>
  );
}
