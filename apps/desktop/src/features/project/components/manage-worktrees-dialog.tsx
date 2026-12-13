import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState } from "react";
import { LoaderCircle, RefreshCw, Trash2 } from "lucide-react";
import type { GitWorktree, WorktreeRemovalPreview } from "@meerkat/protocol";
import { Button } from "@/components/ui/button";
import { previewWorktreeRemoval, removeProjectWorktree } from "@/features/project/api/worktrees";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { withTerminalGuard } from "@/features/terminal/terminal-workspace";

interface ManageWorktreesDialogProps {
  readonly projectId: string;
  readonly worktrees: readonly GitWorktree[];
  readonly loading: boolean;
  readonly listError: string | null;
  readonly refresh: () => Promise<void>;
  readonly onRemoved: (path: string) => Promise<void>;
  readonly onClose: () => void;
}

/** Reviews exact directory removal, references and ignored files; never offers force or branch deletion. */
export function ManageWorktreesDialog({
  projectId,
  worktrees,
  loading,
  listError,
  refresh,
  onRemoved,
  onClose,
}: ManageWorktreesDialogProps) {
  const [path, setPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<WorktreeRemovalPreview | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    setPreview(null);
    setConfirmed(false);
    setError(null);
    if (!path) return;
    const controller = new AbortController();
    setChecking(true);
    void previewWorktreeRemoval(projectId, path, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setPreview(next);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(chatWorkspaceErrorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [projectId, path, epoch]);

  const remove = async () => {
    if (!preview || busy || preview.blockers.length) return;
    setBusy(true);
    setError(null);
    try {
      const result = await withTerminalGuard({ directory: preview.worktree.path }, () =>
        removeProjectWorktree(projectId, {
          path: preview.worktree.path,
          revision: preview.revision,
          confirmIgnoredFiles: confirmed,
        }),
      );
      if (result === null || !live.current) return;
      await onRemoved(preview.worktree.path);
      setPath(null);
      await refresh();
    } catch (cause) {
      if (live.current) setError(chatWorkspaceErrorMessage(cause));
    } finally {
      if (live.current) setBusy(false);
    }
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-3rem)] w-[36rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border bg-background p-5 text-foreground shadow-xl outline-none">
          <Dialog.Title className="text-base font-semibold">
            {path ? "确认删除工作树" : "管理工作树"}
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-xs leading-5 text-muted-foreground">
            删除会移除该工作树的物理目录及 Git 登记，保留分支。使用中的会话需要先切换工作位置。
          </Dialog.Description>
          <div className="mt-4 min-h-0 flex-1 space-y-3 overflow-y-auto">
            {!path ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={loading}
                  onClick={() => void refresh()}
                >
                  <RefreshCw />
                  刷新列表
                </Button>
                {listError ? (
                  <p role="alert" className="text-xs text-destructive">
                    {listError}
                  </p>
                ) : null}
                {worktrees.map((item) => (
                  <div key={item.path} className="flex items-center gap-3 rounded-md border p-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        {item.branch ?? "分离 HEAD"}
                        {item.isMain ? " · 主工作树" : ""}
                      </p>
                      <p className="mt-1 break-all text-xs text-muted-foreground">{item.path}</p>
                      {!item.available || item.prunable || item.locked ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {item.locked ? "已锁定" : "目录不可用或登记已失效"}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={item.isMain || item.locked || !item.available || item.prunable}
                      onClick={() => setPath(item.path)}
                    >
                      <Trash2 />
                      删除
                    </Button>
                  </div>
                ))}
                {!worktrees.length && !loading ? (
                  <p className="text-xs text-muted-foreground">暂无可管理的工作树。</p>
                ) : null}
              </>
            ) : (
              <>
                <p className="break-all rounded-md bg-muted/40 p-3 text-xs">{path}</p>
                {checking ? (
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <LoaderCircle className="size-3 animate-spin" />
                    正在检查会话引用和本地文件…
                  </p>
                ) : null}
                {preview ? (
                  <>
                    <p className="text-sm">分支：{preview.worktree.branch ?? "分离 HEAD"}</p>
                    {preview.worktree.detached ? (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        此 HEAD 没有对应分支，请先自行保存需要保留的提交。
                      </p>
                    ) : null}
                    {preview.blockers.map((reason) => (
                      <p key={reason} className="text-xs text-destructive">
                        {reason}
                      </p>
                    ))}
                    {preview.sessions.length ? (
                      <ul className="space-y-1 text-xs text-muted-foreground">
                        {preview.sessions.map((session) => (
                          <li key={session.sessionId}>
                            {session.name ?? "未命名会话"}
                            {session.archived ? "（已归档）" : ""}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {preview.ignoredCount ? (
                      <div className="space-y-2 rounded-md border p-3 text-xs">
                        <p>
                          包含 {preview.ignoredCount} 项被 Git
                          忽略的本地文件或目录，删除时也会移除：
                        </p>
                        <ul className="space-y-1 font-mono text-muted-foreground">
                          {preview.ignoredPaths.map((item) => (
                            <li className="break-all" key={item}>
                              {item}
                            </li>
                          ))}
                        </ul>
                        {preview.ignoredCount > preview.ignoredPaths.length ? (
                          <p>仅显示前 {preview.ignoredPaths.length} 项。</p>
                        ) : null}
                        <label className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={confirmed}
                            disabled={busy}
                            onChange={(event) => setConfirmed(event.target.checked)}
                          />
                          我确认这些本地文件和目录也会被移除。
                        </label>
                      </div>
                    ) : null}
                  </>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || checking}
                  onClick={() => setEpoch((value) => value + 1)}
                >
                  <RefreshCw />
                  重新检查
                </Button>
              </>
            )}
            {error ? (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {error}
              </p>
            ) : null}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => (path ? setPath(null) : onClose())}
            >
              {path ? "返回" : "关闭"}
            </Button>
            {path ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={
                  busy ||
                  checking ||
                  !preview ||
                  !!preview.blockers.length ||
                  (!!preview.ignoredCount && !confirmed)
                }
                onClick={() => void remove()}
              >
                {busy ? <LoaderCircle className="animate-spin" /> : <Trash2 />}删除工作树
              </Button>
            ) : null}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
