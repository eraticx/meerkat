import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import { PROJECT_NAME_MAX_LENGTH, projectNameLength, type Project } from "@meerkat/protocol";

import { Button } from "@/components/ui/button";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { updateProject } from "@/features/project/api/projects";
import { withTerminalGuard } from "@/features/terminal/terminal-workspace";
import { useTranslation } from "@/lib/i18n";
import { ProjectDirectoryPicker } from "./project-directory-picker";

/**
 * 编辑所有项目的显示名称，以及日常项目的绑定目录，保留本地文件和会话历史。
 * @param props - 当前项目、会话运行状态，以及关闭和保存成功的回调。
 * @returns 编辑表单；仅改名可在会话运行时保存，目录变更沿用现有运行保护。
 */
export function EditProjectDialog({
  project,
  isActive,
  onClose,
  onUpdated,
}: {
  readonly project: Project;
  readonly isActive: boolean;
  readonly onClose: () => void;
  readonly onUpdated: (project: Project) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(project.name);
  const [paths, setPaths] = useState([project.rootPath, ...(project.additionalRootPaths ?? [])]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const selected = [...new Set([...paths, ...(input.trim() ? [input.trim()] : [])])];
  const locked = busy || browsing;
  const trimmedName = name.trim();
  const nameLength = projectNameLength(name);
  const nameError = !trimmedName
    ? t("项目名称不能为空。")
    : nameLength > PROJECT_NAME_MAX_LENGTH
      ? t("项目名称不能超过 {max} 个字符。", { max: PROJECT_NAME_MAX_LENGTH })
      : null;
  const nameChanged = trimmedName !== project.name;
  const original = [project.rootPath, ...(project.additionalRootPaths ?? [])];
  const directoriesChanged =
    project.type === "work" && JSON.stringify(selected) !== JSON.stringify(original);
  // 主要目录不变且保留全部原目录时仅扩大范围，运行中的会话会在当前任务结束后生效。
  const additive =
    selected[0] === project.rootPath && original.every((path) => selected.includes(path));
  const blocked = isActive && directoriesChanged && !additive;
  const canSave =
    !locked &&
    !blocked &&
    !nameError &&
    (nameChanged || directoriesChanged) &&
    selected.length > 0 &&
    selected.length <= 20;

  /** Appends selected existing directories; cancellation and picker failure preserve the draft. */
  const browse = async () => {
    if (locked) return;
    setBrowsing(true);
    setError(null);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const result = await open({ directory: true, multiple: true, title: t("添加项目目录") });
      if (!result || !live.current) return;
      const next = [...new Set([...selected, ...(typeof result === "string" ? [result] : result)])];
      if (next.length > 20) {
        setError(t("一个项目最多添加 20 个目录。"));
        return;
      }
      setPaths(next);
      setInput("");
    } catch {
      if (live.current) setError(t("无法打开目录选择器，请直接输入路径。"));
    } finally {
      if (live.current) setBrowsing(false);
    }
  };

  /** 只提交实际变更的字段，避免仅改名触发目录校验和会话工作区重绑。 */
  const submit = async () => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      const save = () =>
        updateProject(project.id, {
          ...(nameChanged ? { name: trimmedName } : {}),
          ...(directoriesChanged
            ? { rootPath: selected[0] ?? "", additionalRootPaths: selected.slice(1) }
            : {}),
        });
      const updated =
        directoriesChanged && selected[0] !== project.rootPath
          ? await withTerminalGuard({ projectIds: [project.id] }, save)
          : await save();
      if (updated && live.current) onUpdated(updated);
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
        if (!open && !locked) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/30 backdrop-blur-xs" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100vh-2rem)] w-[36rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-t-4 border-t-primary bg-background p-6 text-foreground shadow-xl outline-none">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <Dialog.Title className="text-lg font-semibold">{t("编辑项目")}</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground break-all">
                {t("调整“{name}”的项目信息", { name: project.name })}
              </Dialog.Description>
            </div>
            <Dialog.Close
              disabled={locked}
              aria-label={t("关闭")}
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <X className="size-4" />
            </Dialog.Close>
          </div>
          <form
            className="mt-5 space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="block text-sm font-medium">
              {t("项目名称")} <span className="text-destructive">*</span>
              <div className="relative mt-2">
                <input
                  autoFocus
                  required
                  value={name}
                  disabled={locked}
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={nameError ? "edit-project-name-error" : undefined}
                  onChange={(event) => setName(event.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-background pr-16 pl-3 text-sm outline-none focus-visible:border-ring disabled:opacity-60"
                />
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 font-mono text-xs ${nameError ? "text-destructive" : "text-muted-foreground"}`}
                >
                  {nameLength}/{PROJECT_NAME_MAX_LENGTH}
                </span>
              </div>
              {nameError ? (
                <span
                  id="edit-project-name-error"
                  className="mt-1 block text-xs font-normal text-destructive"
                >
                  {nameError}
                </span>
              ) : null}
            </label>
            {project.type === "work" ? (
              <ProjectDirectoryPicker
                paths={paths}
                input={input}
                disabled={locked}
                browsing={browsing}
                autoFocus={false}
                onInputChange={setInput}
                onChange={setPaths}
                onBrowse={() => void browse()}
              />
            ) : (
              <div className="text-sm font-medium">
                {t("项目目录")}
                <p className="mt-2 text-xs font-normal text-muted-foreground break-all">
                  {project.rootPath}
                </p>
              </div>
            )}
            {isActive && directoriesChanged ? (
              <p role="status" className="text-xs text-muted-foreground">
                {blocked
                  ? t(
                      "项目内有会话正在运行，只能新增目录；移除目录或更换主要目录请等会话结束后再保存。",
                    )
                  : t("运行中的会话会在当前任务结束后使用新增目录。")}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <p className="text-xs text-muted-foreground">
                {t("项目名称仅用于展示，不会重命名本地目录。")}
                {project.type === "work" ? (
                  <>
                    <br />
                    {t("目录变更会应用于后续会话操作，本地文件保留。")}
                  </>
                ) : null}
              </p>
              <div className="flex gap-2">
                <Button type="button" variant="outline" disabled={locked} onClick={onClose}>
                  {t("取消")}
                </Button>
                <Button type="submit" disabled={!canSave}>
                  {busy ? <LoaderCircle className="animate-spin" /> : null}
                  {t("保存")}
                </Button>
              </div>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
