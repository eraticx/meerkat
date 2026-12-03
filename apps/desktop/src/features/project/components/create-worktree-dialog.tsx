import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState } from "react";
import { FolderOpen, LoaderCircle } from "lucide-react";
import { worktreeDirectoryName, type GitWorktree } from "@meerkat/protocol";
import { Button } from "@/components/ui/button";
import { createProjectWorktree } from "@/features/project/api/worktrees";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";

interface CreateWorktreeDialogProps {
  readonly projectId: string;
  readonly worktreePath: string | null;
  readonly suggestedPath: string;
  readonly onCreated: (worktree: GitWorktree) => Promise<void>;
  readonly onClose: () => void;
}

/** 默认在 Meerkat 数据目录下自动建立工作树目录，也允许用户选择自定义目标。 */
export function CreateWorktreeDialog({
  projectId,
  worktreePath,
  suggestedPath,
  onCreated,
  onClose,
}: CreateWorktreeDialogProps) {
  const [branch, setBranch] = useState("");
  const [startPoint, setStartPoint] = useState("HEAD");
  // Freeze the suggested ID for this form; typing changes only the readable branch label.
  const initialSuggestedPath = useRef(suggestedPath).current;
  const defaultPath = initialSuggestedPath.replace(
    /[^\\/]+$/,
    worktreeDirectoryName(branch, initialSuggestedPath.slice(-8)),
  );
  const [customPath, setCustomPath] = useState<string | null>(null);
  const usesDefaultDirectory = customPath === null;
  const [createdWorktree, setCreatedWorktree] = useState<GitWorktree | null>(null);
  const targetPath = createdWorktree?.path ?? customPath ?? defaultPath;
  const [busy, setBusy] = useState(false);
  const [isSelecting, setIsSelecting] = useState(false);
  const fieldsLocked = busy || isSelecting || createdWorktree !== null;
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const chooseDirectory = async () => {
    if (fieldsLocked) return;
    setIsSelecting(true);
    setError(null);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ directory: true, multiple: false, title: "选择工作树目录" });
      if (typeof selected === "string" && live.current) setCustomPath(selected);
    } catch {
      if (live.current) setError("无法打开目录选择器，请重试。");
    } finally {
      if (live.current) setIsSelecting(false);
    }
  };
  const submit = async () => {
    if (busy || isSelecting) return;
    setBusy(true);
    setError(null);
    let created = false;
    try {
      const worktree =
        createdWorktree ??
        (await createProjectWorktree(projectId, {
          branch,
          startPoint,
          targetPath,
          ...(worktreePath ? { worktreePath } : {}),
        }));
      created = true;
      if (!live.current) return;
      setCreatedWorktree(worktree);
      await onCreated(worktree);
      if (live.current) onClose();
    } catch (cause) {
      if (live.current)
        setError(
          `${created ? "工作树已创建，但切换失败，可从列表重新选择。" : ""}${chatWorkspaceErrorMessage(cause)}`,
        );
    } finally {
      if (live.current) setBusy(false);
    }
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy && !isSelecting) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-[30rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border bg-background p-5 text-foreground shadow-xl outline-none">
          <Dialog.Title className="text-base font-semibold">新建工作树</Dialog.Title>
          <Dialog.Description className="mt-1 text-xs leading-5 text-muted-foreground">
            从指定提交检出新分支。当前目录的未提交修改不会复制到新目录。
          </Dialog.Description>
          <form
            className="mt-4 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="block text-xs">
              新分支名称
              <input
                autoFocus
                required
                maxLength={256}
                value={branch}
                disabled={fieldsLocked}
                onChange={(event) => setBranch(event.target.value)}
                placeholder="feat/new-feature"
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm outline-none focus-visible:border-ring"
              />
            </label>
            <label className="block text-xs">
              基准提交
              <input
                required
                maxLength={256}
                value={startPoint}
                disabled={fieldsLocked}
                onChange={(event) => setStartPoint(event.target.value)}
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm outline-none focus-visible:border-ring"
              />
              <span className="mt-1 block text-muted-foreground">
                HEAD 表示当前工作位置的最新提交，也可填写分支、标签或提交 ID。
              </span>
            </label>
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <p>{usesDefaultDirectory ? "默认目录（自动创建）" : "自定义目录"}</p>
                <div className="flex items-center gap-1">
                  {!usesDefaultDirectory ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={fieldsLocked}
                      onClick={() => {
                        setCustomPath(null);
                        setError(null);
                      }}
                    >
                      使用默认目录
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={fieldsLocked}
                    aria-describedby="worktree-target-path"
                    onClick={() => void chooseDirectory()}
                  >
                    {isSelecting ? <LoaderCircle className="animate-spin" /> : <FolderOpen />}
                    选择目录
                  </Button>
                </div>
              </div>
              <p
                id="worktree-target-path"
                aria-live="polite"
                className="break-all text-muted-foreground"
              >
                {targetPath}
              </p>
              <p className="text-muted-foreground">
                {usesDefaultDirectory
                  ? "无需手动选择，点击创建后会自动建立工作树目录。"
                  : "所选目录将作为工作树目标，必须是新目录或空目录。"}
              </p>
            </div>
            {error ? (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || isSelecting}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={
                  busy || isSelecting || !branch.trim() || !startPoint.trim() || !targetPath.trim()
                }
              >
                {busy ? <LoaderCircle className="animate-spin" /> : null}
                {createdWorktree ? "使用已创建的工作树" : "创建并使用"}
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
