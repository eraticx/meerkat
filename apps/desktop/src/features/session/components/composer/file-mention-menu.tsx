import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useState,
} from "react";
import { File, Folder } from "lucide-react";

import type { ProjectFile } from "@meerkat/protocol";

import { searchProjectFiles } from "@/features/project/api/projects";
import { t, useLocaleStore } from "@/lib/i18n";
import { isImeCompositionEvent } from "@/lib/keyboard";

const MENU_ID = "session-file-mention-menu";
const SEARCH_DEBOUNCE_MS = 150;

interface FileMentionRange {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

type FileMentionStatus = "idle" | "loading" | "ready" | "error";

interface UseFileMentionOptions {
  readonly projectId: string | null;
  readonly worktreePath: string | null;
  readonly draft: string;
  readonly disabled: boolean;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly onDraftChange: (draft: string) => void;
}

/** Coordinates project path search, insertion and keyboard navigation for the active @ mention. */
export function useFileMention({
  projectId,
  worktreePath,
  draft,
  disabled,
  textareaRef,
  onDraftChange,
}: UseFileMentionOptions) {
  const [mention, setMention] = useState<FileMentionRange | null>(null);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [status, setStatus] = useState<FileMentionStatus>("idle");
  const [activeIndex, setActiveIndex] = useState(0);

  const close = useCallback(() => {
    setMention(null);
    setFiles([]);
    setStatus("idle");
    setActiveIndex(0);
  }, []);

  useEffect(() => {
    if (
      disabled ||
      !projectId ||
      (mention && draft.slice(mention.start, mention.end) !== `@${mention.query}`)
    ) {
      close();
    }
  }, [close, disabled, draft, mention, projectId]);

  useEffect(() => {
    close();
  }, [close, projectId, worktreePath]);

  useEffect(() => {
    if (!projectId || !mention || disabled) return;
    const controller = new AbortController();
    setFiles([]);
    setStatus("loading");
    setActiveIndex(0);
    const timeout = window.setTimeout(() => {
      void searchProjectFiles(projectId, mention.query, controller.signal, worktreePath)
        .then((nextFiles) => {
          if (controller.signal.aborted) return;
          setFiles(nextFiles);
          setStatus("ready");
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setFiles([]);
          setStatus("error");
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [disabled, mention, projectId, worktreePath]);

  const update = useCallback(
    (value: string, caret: number) => {
      if (!projectId || disabled) {
        close();
        return;
      }
      const nextMention = findFileMention(value, caret);
      setMention((current) =>
        current &&
        nextMention &&
        current.start === nextMention.start &&
        current.end === nextMention.end &&
        current.query === nextMention.query
          ? current
          : nextMention,
      );
      if (!nextMention) {
        setFiles([]);
        setStatus("idle");
        setActiveIndex(0);
      }
    },
    [close, disabled, projectId],
  );

  const select = useCallback(
    (file: ProjectFile) => {
      if (!mention) return;
      const insertedMention = formatFileMention(file.path);
      const nextDraft = `${draft.slice(0, mention.start)}${insertedMention} ${draft.slice(mention.end)}`;
      const nextCaret = mention.start + insertedMention.length + 1;
      onDraftChange(nextDraft);
      close();
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
      });
    },
    [close, draft, mention, onDraftChange, textareaRef],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!mention || isImeCompositionEvent(event)) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return true;
      }
      if (files.length === 0) {
        if (event.key === "Enter" && !event.shiftKey && status === "loading") {
          event.preventDefault();
          return true;
        }
        return false;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const offset = event.key === "ArrowDown" ? 1 : -1;
        setActiveIndex((current) => (current + offset + files.length) % files.length);
        return true;
      }
      if ((event.key === "Enter" && !event.shiftKey) || (event.key === "Tab" && !event.shiftKey)) {
        event.preventDefault();
        const file = files[activeIndex];
        if (file) select(file);
        return true;
      }
      return false;
    },
    [activeIndex, close, files, mention, select, status],
  );

  const isOpen = mention !== null && status !== "idle";
  return {
    files,
    status,
    activeIndex,
    isOpen,
    menuId: MENU_ID,
    activeOptionId: isOpen && files[activeIndex] ? `${MENU_ID}-option-${activeIndex}` : undefined,
    update,
    close,
    select,
    highlight: setActiveIndex,
    handleKeyDown,
  };
}

interface FileMentionMenuProps {
  readonly files: readonly ProjectFile[];
  readonly status: FileMentionStatus;
  readonly activeIndex: number;
  readonly onActiveIndexChange: (index: number) => void;
  readonly onSelect: (file: ProjectFile) => void;
}

/** Renders ranked project files and directories for the active @ mention. */
export function FileMentionMenu({
  files,
  status,
  activeIndex,
  onActiveIndexChange,
  onSelect,
}: FileMentionMenuProps) {
  useLocaleStore((state) => state.locale);
  useEffect(() => {
    document
      .getElementById(`${MENU_ID}-option-${activeIndex}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  return (
    <div
      id={MENU_ID}
      role="listbox"
      aria-label={t("项目文件和文件夹")}
      className="absolute right-0 bottom-[calc(100%+0.5rem)] left-0 z-40 max-h-72 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
    >
      {status === "loading" ? (
        <MenuState>{t("正在查找文件和文件夹")}</MenuState>
      ) : status === "error" ? (
        <MenuState destructive>{t("无法读取项目文件和文件夹")}</MenuState>
      ) : files.length === 0 ? (
        <MenuState>{t("未找到匹配文件或文件夹")}</MenuState>
      ) : (
        files.map((file, index) => {
          const { directory, name } = splitFilePath(file.path);
          const Icon = file.kind === "directory" ? Folder : File;
          return (
            <button
              key={file.path}
              id={`${MENU_ID}-option-${index}`}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              title={file.path}
              className="grid h-10 w-full grid-cols-[20px_minmax(0,1fr)] items-center gap-2 rounded-sm px-2 text-left text-sm outline-none aria-selected:bg-accent aria-selected:text-accent-foreground"
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onActiveIndexChange(index)}
              onClick={() => onSelect(file)}
            >
              <Icon className="size-4 text-muted-foreground" />
              <span className="min-w-0 truncate">
                <span className="text-muted-foreground">{directory}</span>
                <span>{name}</span>
              </span>
            </button>
          );
        })
      )}
    </div>
  );
}

function MenuState({
  children,
  destructive = false,
}: {
  readonly children: string;
  readonly destructive?: boolean;
}) {
  return (
    <div
      className={`flex h-10 items-center px-2 text-xs ${destructive ? "text-destructive" : "text-muted-foreground"}`}
    >
      {children}
    </div>
  );
}

function findFileMention(value: string, caret: number): FileMentionRange | null {
  const beforeCaret = value.slice(0, caret);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(beforeCaret);
  if (!match) return null;
  const query = match[1] ?? "";
  const start = beforeCaret.length - query.length - 1;
  const suffixLength = /^[^\s@]*/.exec(value.slice(caret))?.[0].length ?? 0;
  return {
    start,
    end: caret + suffixLength,
    query: `${query}${value.slice(caret, caret + suffixLength)}`,
  };
}

function formatFileMention(path: string): string {
  if (!/[\s"]/.test(path)) return `@${path}`;
  return `@"${path.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function splitFilePath(path: string): { directory: string; name: string } {
  const separator = path.lastIndexOf("/");
  return separator < 0
    ? { directory: "", name: path }
    : { directory: path.slice(0, separator + 1), name: path.slice(separator + 1) };
}
