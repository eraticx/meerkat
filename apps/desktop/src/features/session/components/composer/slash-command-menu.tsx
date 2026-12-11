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

/**
 * Uses the command catalog to suggest and select a slash invocation at the draft caret.
 * @param options - Catalog scope, draft state, and callbacks for the composer actions.
 * @returns The available commands and the state and handlers for both composer menus.
 */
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
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null);

  const close = useCallback(() => {
    setRange(null);
    setHighlightedIndex(null);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    close();
    setCommands([]);
    setStatus("loading");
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
  }, [close, projectId, worktreePath]);

  const hasValidRange = range !== null && draft.slice(range.start, range.end) === `/${range.query}`;
  useEffect(() => {
    if (disabled || (range && !hasValidRange)) close();
  }, [close, disabled, hasValidRange, range]);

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

  const isOpen = !disabled && hasValidRange && status === "ready" && filteredCommands.length > 0;
  // A bare slash opens the catalog for browsing without preselecting an action.
  const activeIndex = isOpen ? (highlightedIndex ?? (range.query ? 0 : null)) : null;
  const activeCommand = activeIndex === null ? undefined : filteredCommands[activeIndex];

  useEffect(() => setHighlightedIndex(null), [filteredCommands, range?.start]);

  const update = useCallback(
    ({ value, selectionStart, selectionEnd }: HTMLTextAreaElement) => {
      if (disabled || selectionStart !== selectionEnd) {
        close();
        return;
      }
      setRange(findSlashCommand(value, selectionStart));
    },
    [close, disabled],
  );

  /** Applies the chosen action or moves its invocation to the start of the draft for dispatch. */
  const select = useCallback(
    (command: SlashCommandItem, fromAddMenu = false) => {
      if (disabled || (!fromAddMenu && !isOpen)) return;
      const selection = fromAddMenu ? null : range;
      const start = selection?.start ?? 0;
      const before = draft.slice(0, start);
      const after = draft.slice(selection?.end ?? 0);
      // Remove the separator after a selected token while preserving line breaks.
      const body = before + (selection ? after.replace(/^[ \t]/u, "") : after);

      close();
      if (command.kind === "internal" && command.id === "new") {
        onDraftChange(fromAddMenu ? "" : body);
        onNewSession();
        return;
      }
      const isCompact = command.kind === "internal" && command.id === "compact";
      if (isCompact && fromAddMenu) {
        onCompact();
        return;
      }

      let nextCaret = selection?.start;
      if (command.kind === "internal" && command.id === "plan") {
        if (selection) onDraftChange(body);
        onPlan();
      } else if (isCompact && body.trim()) {
        onDraftChange(body);
        onCompact();
      } else {
        const prefix = `${command.invocation} `;
        onDraftChange(`${prefix}${body}`);
        nextCaret = prefix.length + start;
      }
      window.requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        textarea?.focus();
        if (nextCaret !== undefined) textarea?.setSelectionRange(nextCaret, nextCaret);
      });
    },
    [
      close,
      disabled,
      draft,
      isOpen,
      onCompact,
      onDraftChange,
      onNewSession,
      onPlan,
      range,
      textareaRef,
    ],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!isOpen || isImeCompositionEvent(event)) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return true;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const moveDown = event.key === "ArrowDown";
        const count = filteredCommands.length;
        if (activeIndex === null) {
          setHighlightedIndex(moveDown ? 0 : count - 1);
        } else {
          const offset = moveDown ? 1 : -1;
          setHighlightedIndex((activeIndex + offset + count) % count);
        }
        return true;
      }
      if (activeCommand && !event.shiftKey && (event.key === "Enter" || event.key === "Tab")) {
        event.preventDefault();
        select(activeCommand);
        return true;
      }
      return false;
    },
    [activeCommand, activeIndex, close, filteredCommands.length, isOpen, select],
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

  return {
    commands: filteredCommands,
    availableCommands: eligibleCommands,
    status,
    activeIndex,
    isOpen,
    menuId: MENU_ID,
    activeOptionId: activeCommand ? `${MENU_ID}-option-${activeIndex}` : undefined,
    update,
    close,
    select,
    executeInternal,
    highlight: setHighlightedIndex,
    handleKeyDown,
  };
}

interface SlashCommandMenuProps {
  readonly commands: readonly SlashCommandItem[];
  readonly activeIndex: number | null;
  readonly onActiveIndexChange: (index: number) => void;
  readonly onSelect: (command: SlashCommandItem) => void;
}

/** Renders the available matches with an optional highlighted action. */
export function SlashCommandMenu({
  commands,
  activeIndex,
  onActiveIndexChange,
  onSelect,
}: SlashCommandMenuProps) {
  useLocaleStore((state) => state.locale);
  useEffect(() => {
    if (activeIndex === null) return;
    document
      .getElementById(`${MENU_ID}-option-${activeIndex}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, commands]);

  return (
    <div
      id={MENU_ID}
      role="listbox"
      aria-label={t("斜杠指令")}
      className="absolute right-0 bottom-[calc(100%+0.5rem)] left-0 z-40 max-h-80 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
    >
      {commands.map((command, index) => {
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
              tabIndex={-1}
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
      })}
    </div>
  );
}

/** Finds the complete slash token around the caret and excludes multi-segment paths. */
function findSlashCommand(value: string, caret: number): SlashCommandRange | null {
  const beforeCaret = value.slice(0, caret);
  const prefix = /(?:^|\s)(\/[^\s/]*)$/u.exec(beforeCaret)?.[1];
  if (!prefix) return null;
  const suffix = /^\S*/u.exec(value.slice(caret))?.[0] ?? "";
  if (suffix.includes("/")) return null;
  return {
    start: caret - prefix.length,
    end: caret + suffix.length,
    query: prefix.slice(1) + suffix,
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
