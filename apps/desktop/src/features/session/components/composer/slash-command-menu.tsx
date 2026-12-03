import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { ClipboardList, Minimize2, Plug, RotateCcw, Sparkles } from "lucide-react";

import type { SlashCommandItem } from "@meerkat/protocol";

import { listSlashCommands } from "@/features/session/api/slash-commands";
import { t, useLocaleStore } from "@/lib/i18n";
import { isImeCompositionEvent } from "@/lib/keyboard";

const MENU_ID = "session-slash-command-menu";

interface SlashCommandRange {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export type SlashCommandStatus = "loading" | "ready" | "error";

interface UseSlashCommandOptions {
  readonly projectId: string | null;
  readonly worktreePath: string | null;
  readonly draft: string;
  readonly canCompact: boolean;
  readonly disabled: boolean;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly onDraftChange: (draft: string) => void;
  readonly onNewSession: () => void;
  readonly onCompact: () => void;
  readonly onPlan: () => void;
}

/** Coordinates slash catalog loading, filtering, insertion and keyboard navigation. */
export function useSlashCommand({
  projectId,
  worktreePath,
  draft,
  canCompact,
  disabled,
  textareaRef,
  onDraftChange,
  onNewSession,
  onCompact,
  onPlan,
}: UseSlashCommandOptions) {
  const [commands, setCommands] = useState<SlashCommandItem[]>([]);
  const [range, setRange] = useState<SlashCommandRange | null>(null);
  const [status, setStatus] = useState<SlashCommandStatus>("loading");
  const [activeIndex, setActiveIndex] = useState(0);

  const close = useCallback(() => {
    setRange(null);
    setActiveIndex(0);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setCommands([]);
    setRange(null);
    setStatus("loading");
    setActiveIndex(0);
    void listSlashCommands(projectId, controller.signal, worktreePath)
      .then((nextCommands) => {
        if (controller.signal.aborted) return;
        setCommands(nextCommands);
        setStatus("ready");
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setCommands([]);
        setStatus("error");
      });
    return () => controller.abort();
  }, [projectId, worktreePath]);

  useEffect(() => {
    if (disabled || (range && draft.slice(range.start, range.end) !== `/${range.query}`)) close();
  }, [close, disabled, draft, range]);

  const eligibleCommands = useMemo(
    () =>
      canCompact
        ? commands
        : commands.filter((command) => command.kind !== "internal" || command.id !== "compact"),
    [canCompact, commands],
  );
  const filteredCommands = useMemo(() => {
    const query = range?.query.toLowerCase() ?? "";
    if (!query) return eligibleCommands;
    return eligibleCommands.filter((command) =>
      [command.name, command.description, command.invocation.slice(1)]
        .join(" ")
        .toLowerCase()
        .includes(query),
    );
  }, [eligibleCommands, range?.query]);

  useEffect(() => setActiveIndex(0), [range?.query]);

  const update = useCallback(
    (value: string, caret: number) => {
      if (disabled) {
        close();
        return;
      }
      setRange(findSlashCommand(value, caret));
    },
    [close, disabled],
  );

  // Menu selections execute built-in actions or prepend invocations without requiring a typed slash.
  const select = useCallback(
    (command: SlashCommandItem, fromAddMenu = false) => {
      if (command.kind === "internal" && command.id === "new") {
        onDraftChange("");
        close();
        onNewSession();
        return;
      }
      if (command.kind === "internal" && command.id === "plan") {
        if (!fromAddMenu && range)
          onDraftChange(`${draft.slice(0, range.start)}${draft.slice(range.end)}`.trimStart());
        close();
        onPlan();
        window.requestAnimationFrame(() => textareaRef.current?.focus());
        return;
      }
      if (fromAddMenu && command.kind === "internal" && command.id === "compact") {
        close();
        onCompact();
        return;
      }
      const insertionRange = fromAddMenu ? { start: 0, end: 0 } : range;
      if (!insertionRange) return;
      const { start, end } = insertionRange;
      const nextDraft = `${draft.slice(0, start)}${command.invocation} ${draft.slice(end)}`;
      const nextCaret = start + command.invocation.length + 1;
      onDraftChange(nextDraft);
      close();
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
      });
    },
    [close, draft, onCompact, onDraftChange, onNewSession, onPlan, range, textareaRef],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!range || isImeCompositionEvent(event)) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return true;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (filteredCommands.length > 0) {
          const offset = event.key === "ArrowDown" ? 1 : -1;
          setActiveIndex(
            (current) => (current + offset + filteredCommands.length) % filteredCommands.length,
          );
        }
        return true;
      }
      if ((event.key === "Enter" && !event.shiftKey) || (event.key === "Tab" && !event.shiftKey)) {
        event.preventDefault();
        const command = filteredCommands[activeIndex];
        if (command) select(command);
        return true;
      }
      return false;
    },
    [activeIndex, close, filteredCommands, range, select],
  );

  const executeInternal = useCallback((): boolean => {
    const invocation = draft.trim();
    if (invocation === "/new") {
      onDraftChange("");
      close();
      onNewSession();
      return true;
    }
    if (invocation === "/compact") {
      if (canCompact) {
        onDraftChange("");
        close();
        onCompact();
      }
      return true;
    }
    if (invocation === "/plan") {
      onDraftChange("");
      close();
      onPlan();
      return true;
    }
    return false;
  }, [canCompact, close, draft, onCompact, onDraftChange, onNewSession, onPlan]);

  const isOpen = range !== null;
  return {
    commands: filteredCommands,
    availableCommands: eligibleCommands,
    status,
    activeIndex,
    isOpen,
    menuId: MENU_ID,
    activeOptionId:
      isOpen && filteredCommands[activeIndex] ? `${MENU_ID}-option-${activeIndex}` : undefined,
    update,
    close,
    select,
    executeInternal,
    highlight: setActiveIndex,
    handleKeyDown,
  };
}

interface SlashCommandMenuProps {
  readonly commands: readonly SlashCommandItem[];
  readonly status: SlashCommandStatus;
  readonly activeIndex: number;
  readonly onActiveIndexChange: (index: number) => void;
  readonly onSelect: (command: SlashCommandItem) => void;
}

/** Renders filtered slash commands grouped by internal, MCP and Skill categories. */
export function SlashCommandMenu({
  commands,
  status,
  activeIndex,
  onActiveIndexChange,
  onSelect,
}: SlashCommandMenuProps) {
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
      aria-label={t("斜杠指令")}
      className="absolute right-0 bottom-[calc(100%+0.5rem)] left-0 z-40 max-h-80 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
    >
      {status === "loading" ? (
        <MenuState>{t("正在加载指令")}</MenuState>
      ) : status === "error" ? (
        <MenuState destructive>{t("无法读取指令")}</MenuState>
      ) : commands.length === 0 ? (
        <MenuState>{t("未找到匹配指令")}</MenuState>
      ) : (
        commands.map((command, index) => {
          const Icon =
            command.kind === "internal"
              ? command.id === "compact"
                ? Minimize2
                : command.id === "plan"
                  ? ClipboardList
                  : RotateCcw
              : command.kind === "mcp"
                ? Plug
                : Sparkles;
          const showsHeading = commands[index - 1]?.kind !== command.kind;
          const description =
            command.kind === "internal" ? t(command.description) : command.description;
          return (
            <div key={`${command.kind}:${command.id}`}>
              {showsHeading ? (
                <div className="px-2 pt-2 pb-1 text-xs text-muted-foreground first:pt-1">
                  {groupLabel(command.kind)}
                </div>
              ) : null}
              <button
                id={`${MENU_ID}-option-${index}`}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className="grid h-10 w-full grid-cols-[20px_minmax(0,1fr)] items-center gap-2 rounded-sm px-2 text-left outline-none aria-selected:bg-accent aria-selected:text-accent-foreground"
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onActiveIndexChange(index)}
                onClick={() => onSelect(command)}
              >
                <Icon className="size-4 text-muted-foreground" />
                <span className="flex min-w-0 items-baseline gap-2 overflow-hidden">
                  <span className="shrink-0 text-sm">{command.name}</span>
                  <span className="truncate text-sm text-muted-foreground">{description}</span>
                </span>
              </button>
            </div>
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

function findSlashCommand(value: string, caret: number): SlashCommandRange | null {
  const beforeCaret = value.slice(0, caret);
  const match = /^\/([^\s/]*)$/.exec(beforeCaret);
  if (!match) return null;
  const query = match[1] ?? "";
  const suffixLength = /^[^\s/]*/.exec(value.slice(caret))?.[0].length ?? 0;
  return {
    start: 0,
    end: caret + suffixLength,
    query: `${query}${value.slice(caret, caret + suffixLength)}`,
  };
}

function groupLabel(kind: SlashCommandItem["kind"]): string {
  switch (kind) {
    case "internal":
      return t("内部指令");
    case "mcp":
      return "MCP";
    case "skill":
      return t("技能");
  }
}
