import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Clapperboard, Code, FolderOpen, Info, LoaderCircle, X } from "lucide-react";
import {
  DEFAULT_VIDEO_PROJECT_CONFIG,
  PROJECT_NAME_MAX_LENGTH,
  VIDEO_PROJECT_NAME_FORBIDDEN_PATTERN,
  projectNameLength,
  type Project,
  type ProjectType,
  type VideoAspectRatio,
  type VideoStylePreset,
} from "@meerkat/protocol";
import { Button } from "@/components/ui/button";
import { chatWorkspaceErrorMessage } from "@/lib/api/chat-workspace-errors";
import { createProject, getProjectCreationOptions } from "@/features/project/api/projects";
import { ProjectDirectoryPicker } from "./project-directory-picker";
import { cn } from "@/lib/utils";

const ASPECT_RATIOS: readonly { value: VideoAspectRatio; label: string }[] = [
  { value: "16:9", label: "16:9 横屏" },
  { value: "9:16", label: "9:16 竖屏" },
  { value: "1:1", label: "1:1 方形" },
];

const STYLE_PRESETS: readonly { value: VideoStylePreset; label: string }[] = [
  { value: "cinematic", label: "电影质感（Cinematic 35mm）" },
];

const fieldClass =
  "h-10 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus-visible:border-ring disabled:opacity-60";

/** Joins a parent directory and one name using the parent's own separator style. */
function joinPreview(parent: string, name: string): string {
  const separator = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return /[\\/]$/.test(parent) ? `${parent}${name}` : `${parent}${separator}${name}`;
}

/** Returns a name error, applying directory-name restrictions only to video projects. */
function projectNameError(name: string, type: ProjectType): string | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (projectNameLength(trimmed) > PROJECT_NAME_MAX_LENGTH)
    return `项目名称不能超过 ${PROJECT_NAME_MAX_LENGTH} 个字符。`;
  if (
    type === "video" &&
    (trimmed === "." || trimmed === ".." || VIDEO_PROJECT_NAME_FORBIDDEN_PATTERN.test(trimmed))
  )
    return '项目名称不能包含 \\ / : * ? " < > | 等字符。';
  return null;
}

/**
 * 新建项目弹窗：日常工作绑定主目录与附加目录，视频创作新建独立目录并保存画面配置。
 * 两种类型均须填写项目名称；日常工作名称只用于展示，不影响绑定目录。
 *
 * @param onClose - 取消或创建完成后关闭弹窗；提交进行中不可关闭。
 * @param onCreated - 后端返回项目后调用，用于更新列表并选中新项目。
 */
export function CreateProjectDialog({
  onClose,
  onCreated,
}: {
  readonly onClose: () => void;
  readonly onCreated: (project: Project) => void;
}) {
  const [type, setType] = useState<ProjectType>("work");
  const [workPath, setWorkPath] = useState("");
  const [workPaths, setWorkPaths] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [defaultParent, setDefaultParent] = useState<string | null>(null);
  const [aspectRatio, setAspectRatio] = useState(DEFAULT_VIDEO_PROJECT_CONFIG.aspectRatio);
  const [stylePreset, setStylePreset] = useState(DEFAULT_VIDEO_PROJECT_CONFIG.stylePreset);
  const [busy, setBusy] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    const controller = new AbortController();
    void getProjectCreationOptions(controller.signal)
      .then((options) => setDefaultParent(options.video.defaultParentPath))
      .catch(() => {
        if (!controller.signal.aborted) setError("无法读取默认存储位置，请通过“浏览”选择。");
      });
    return () => {
      live.current = false;
      controller.abort();
    };
  }, []);

  const parent = parentPath ?? defaultParent;
  const trimmedName = name.trim();
  const nameError = projectNameError(name, type);
  const locked = busy || browsing;
  const selectedPaths = [...new Set([...workPaths, ...(workPath.trim() ? [workPath.trim()] : [])])];
  const canSubmit =
    Boolean(trimmedName) &&
    !nameError &&
    (type === "work" ? selectedPaths.length > 0 && selectedPaths.length <= 20 : Boolean(parent));

  /** 打开原生目录选择器；取消或不可用时保留原有选择。 */
  const browse = async (title: string, apply: (paths: string[]) => void, multiple = false) => {
    if (locked) return;
    setBrowsing(true);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({ directory: true, multiple, title });
      if (selected && live.current) apply(typeof selected === "string" ? [selected] : selected);
    } catch {
      if (live.current) setError("无法打开目录选择器，请直接输入路径。");
    } finally {
      if (live.current) setBrowsing(false);
    }
  };

  const submit = async () => {
    if (!canSubmit || locked) return;
    setBusy(true);
    setError(null);
    try {
      const project = await createProject(
        type === "work"
          ? {
              type: "work",
              name: trimmedName,
              rootPath: selectedPaths[0] ?? "",
              additionalRootPaths: selectedPaths.slice(1),
            }
          : {
              type: "video",
              name: trimmedName,
              ...(parentPath ? { parentPath } : {}),
              videoConfig: { aspectRatio, stylePreset },
            },
      );
      if (live.current) onCreated(project);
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
            <div>
              <Dialog.Title className="flex items-center gap-2 text-lg font-semibold">
                <span aria-hidden="true" className="size-2.5 rounded-full bg-primary" />
                新建项目
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                选择项目工作类型并配置基础信息
              </Dialog.Description>
            </div>
            <Dialog.Close
              disabled={locked}
              aria-label="关闭"
              className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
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
            <fieldset disabled={locked}>
              <legend className="mb-2 text-sm font-medium">选择工作类型</legend>
              <div role="radiogroup" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TypeCard
                  selected={type === "work"}
                  onSelect={() => setType("work")}
                  icon={<Code className="size-4" />}
                  title="日常工作"
                  description="绑定一个或多个本地目录，支持代码编辑、Git 审查与终端工具"
                />
                <TypeCard
                  selected={type === "video"}
                  onSelect={() => setType("video")}
                  icon={<Clapperboard className="size-4" />}
                  title="视频创作"
                  badge="Beta"
                  description="新建独立的视频项目目录，并保存画面比例与基调"
                />
              </div>
            </fieldset>

            <label className="block text-sm font-medium">
              项目名称 <span className="text-destructive">*</span>
              <div className="relative mt-2">
                <input
                  autoFocus
                  required
                  value={name}
                  disabled={locked}
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={nameError ? "project-name-error" : undefined}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={type === "work" ? "例如：我的工作项目" : "例如：雨夜科幻微电影"}
                  className={cn(fieldClass, "pr-16")}
                />
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 font-mono text-xs",
                    nameError ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {projectNameLength(name)}/{PROJECT_NAME_MAX_LENGTH}
                </span>
              </div>
              {nameError ? (
                <span
                  id="project-name-error"
                  className="mt-1 block text-xs font-normal text-destructive"
                >
                  {nameError}
                </span>
              ) : null}
            </label>

            {type === "work" ? (
              <ProjectDirectoryPicker
                paths={workPaths}
                input={workPath}
                disabled={locked}
                browsing={browsing}
                autoFocus={false}
                onInputChange={setWorkPath}
                onChange={setWorkPaths}
                onBrowse={() =>
                  void browse(
                    "选择项目目录",
                    (paths) => {
                      const next = [...new Set([...selectedPaths, ...paths])];
                      if (next.length > 20) {
                        setError("一个项目最多添加 20 个目录。");
                        return;
                      }
                      setWorkPaths(next);
                      setWorkPath("");
                      setError(null);
                    },
                    true,
                  )
                }
              />
            ) : (
              <>
                <div className="text-sm font-medium">
                  <span id="video-location-label">存储位置</span>
                  <div className="mt-2 flex gap-2">
                    <p
                      aria-labelledby="video-location-label"
                      aria-live="polite"
                      title={parent ? joinPreview(parent, trimmedName || "项目名称") : undefined}
                      className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 font-mono text-xs font-normal"
                    >
                      <FolderOpen
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        {parent ? joinPreview(parent, trimmedName || "项目名称") : "读取默认位置…"}
                      </span>
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 px-4"
                      disabled={locked}
                      onClick={() =>
                        void browse("选择存储位置", (paths) => setParentPath(paths[0] ?? null))
                      }
                    >
                      {browsing ? <LoaderCircle className="animate-spin" /> : null}
                      浏览…
                    </Button>
                  </div>
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">
                    将在所选位置下新建以项目名称命名的目录，已有目录不会被覆盖。
                    {parentPath ? (
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => setParentPath(null)}
                        className="ml-1 underline underline-offset-2 hover:text-foreground"
                      >
                        恢复默认位置
                      </button>
                    ) : null}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <fieldset disabled={locked}>
                    <legend className="mb-2 text-sm font-medium">画面比例</legend>
                    <div
                      role="radiogroup"
                      className="flex h-10 rounded-lg border border-border bg-muted/40 p-1"
                    >
                      {ASPECT_RATIOS.map((item) => (
                        <button
                          key={item.value}
                          type="button"
                          role="radio"
                          aria-checked={aspectRatio === item.value}
                          onClick={() => setAspectRatio(item.value)}
                          className={cn(
                            "flex-1 rounded-md text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                            aspectRatio === item.value
                              ? "bg-background font-semibold text-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <label className="block text-sm font-medium">
                    画面基调
                    <select
                      value={stylePreset}
                      disabled={locked}
                      onChange={(event) => setStylePreset(event.target.value as VideoStylePreset)}
                      className={cn(fieldClass, "mt-2")}
                    >
                      {STYLE_PRESETS.map((item) => (
                        <option key={item.value} value={item.value}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </>
            )}

            {error ? (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {error}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Info className="size-3.5" aria-hidden="true" />
                {type === "video" ? "画面配置将随项目保存" : "项目文件保留在原目录"}
              </p>
              <div className="flex gap-2">
                <Button type="button" variant="outline" disabled={locked} onClick={onClose}>
                  取消
                </Button>
                <Button type="submit" disabled={!canSubmit || locked}>
                  {busy ? <LoaderCircle className="animate-spin" /> : null}
                  确定创建
                  {busy ? null : <ArrowRight />}
                </Button>
              </div>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 工作类型单选卡片。 */
function TypeCard({
  selected,
  onSelect,
  icon,
  title,
  badge,
  description,
}: {
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly icon: ReactNode;
  readonly title: string;
  readonly badge?: string;
  readonly description: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "relative flex flex-col items-start gap-2 rounded-xl border p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60",
        selected ? "border-2 border-primary bg-primary/5" : "border-border hover:bg-muted/40",
      )}
    >
      <span className="flex items-center gap-2">
        <span
          className={cn(
            "flex size-8 items-center justify-center rounded-lg",
            selected ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
          )}
        >
          {icon}
        </span>
        {badge ? (
          <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
            {badge}
          </span>
        ) : null}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "absolute top-4 right-4 flex size-4 items-center justify-center rounded-full border",
          selected ? "border-primary" : "border-border",
        )}
      >
        {selected ? <span className="size-2 rounded-full bg-primary" /> : null}
      </span>
      <span className="text-sm font-semibold">{title}</span>
      <span className="text-xs leading-5 text-muted-foreground">{description}</span>
    </button>
  );
}
