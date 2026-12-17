import type {
  CanvasDefinition,
  CanvasPrompt,
  CanvasReference,
  VideoAsset,
} from "@meerkat/protocol";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { canvasId, downstreamCanvasNodeIds } from "../state/draft";
import {
  adjacentChip,
  CARET_GUARD,
  focusPrompt,
  isChip,
  isGuardOnlyText,
  placeCaretAfterChip,
  placeCaretBeforeChip,
  readPrompt,
  repositionCaretAroundChips,
  setCaret,
  stripCaretGuard,
  syncEditorGuards,
  writePrompt,
} from "./prompt-editor-dom";
import { CanvasPromptInputsBar, type PromptInputItem } from "./prompt-inputs-bar";
import { captureEditorRange, findActivePromptMention, insertChipAtRange } from "./prompt-mention";
import {
  CanvasPromptMentionMenu,
  type PromptMentionMenuState,
  type PromptMentionOption,
} from "./prompt-mention-menu";

function referenceLabel(definition: CanvasDefinition, source: CanvasReference["source"]): string {
  if (source.kind === "node-output")
    return (
      definition.nodes.find((node) => node.nodeId === source.nodeId)?.config.title ?? "已失效引用"
    );
  return source.kind === "asset" ? "项目图片" : "历史图片";
}

/** 在同一个生图编辑区就地管理输入图胶囊与提示词，支持点击胶囊或输入 @ 在光标处插入引用。 */
export function CanvasPromptEditor({
  projectId,
  prompt,
  definition,
  nodeId,
  disabled,
  maxInputImages,
  currentImages,
  referenceImages,
  lockedReferenceIds,
  onChange,
  onInsertReference,
  onRemoveReference,
}: {
  readonly projectId: string;
  readonly prompt: CanvasPrompt;
  readonly definition: CanvasDefinition;
  readonly nodeId: string;
  readonly disabled: boolean;
  readonly maxInputImages: number | null;
  readonly currentImages: Readonly<Record<string, VideoAsset>>;
  readonly referenceImages: Readonly<Record<string, VideoAsset>>;
  readonly lockedReferenceIds: readonly string[];
  readonly onChange: (prompt: CanvasPrompt) => boolean;
  readonly onInsertReference: (
    source: CanvasReference["source"],
    referenceId: string,
    prompt: CanvasPrompt,
  ) => boolean;
  readonly onRemoveReference: (referenceId: string) => void;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const displayed = useRef<string | null>(null);
  const composing = useRef(false);
  const savedRange = useRef<Range | null>(null);
  const [mentionMenu, setMentionMenu] = useState<PromptMentionMenuState | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const references = definition.references
    .filter((reference) => reference.targetNodeId === nodeId)
    .sort((a, b) => a.order - b.order);
  const lockedReferences = new Set(lockedReferenceIds);
  const labels = new Map(
    references.map((reference) => [reference.id, referenceLabel(definition, reference.source)]),
  );
  const connectedNodes = new Set(
    references.flatMap(({ source }) => (source.kind === "node-output" ? [source.nodeId] : [])),
  );
  const downstreamNodes = downstreamCanvasNodeIds(definition, nodeId);
  const availableNodes = definition.nodes.filter(
    (node) =>
      node.nodeId !== nodeId &&
      node.nodeType === "image" &&
      !connectedNodes.has(node.nodeId) &&
      !downstreamNodes.has(node.nodeId),
  );

  const inputItems: PromptInputItem[] = references.map((reference) => {
    const sourceNodeId = reference.source.kind === "node-output" ? reference.source.nodeId : null;
    return {
      referenceId: reference.id,
      source: reference.source,
      title: labels.get(reference.id) ?? "已失效引用",
      image:
        referenceImages[reference.id] ?? (sourceNodeId ? currentImages[sourceNodeId] : undefined),
      locked: lockedReferences.has(reference.id),
    };
  });

  const allMentionOptions: PromptMentionOption[] = [
    ...inputItems.map((item) => ({
      key: `ref:${item.referenceId}`,
      referenceId: item.referenceId,
      source: item.source,
      title: item.title,
      image: item.image,
      connected: true,
    })),
    ...availableNodes.map((node) => ({
      key: `node:${node.nodeId}`,
      referenceId: null,
      source: { kind: "node-output", nodeId: node.nodeId } as const,
      title: node.config.title,
      image: currentImages[node.nodeId],
      connected: false,
    })),
  ];

  const normalizedQuery = mentionMenu?.query.trim().toLowerCase() ?? "";
  const filteredOptions = mentionMenu
    ? allMentionOptions.filter(
        (option) => !normalizedQuery || option.title.toLowerCase().includes(normalizedQuery),
      )
    : [];
  const highlightedIndex =
    filteredOptions.length > 0 ? Math.min(activeIndex, filteredOptions.length - 1) : -1;

  const placeholder = "描述你想生成或修改的画面… 输入 @ 可引用画布图片";
  const empty = !prompt.segments.some((part) => part.type === "reference" || part.text.length > 0);
  const displayKey = (value: CanvasPrompt) =>
    JSON.stringify([value.segments, [...labels], disabled]);
  const key = displayKey(prompt);

  // 让浏览器保管正在编辑的 DOM。已接收的输入原样保留，避免每次保存重置光标和撤销栈。
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor || composing.current) return;
    if (displayed.current !== key) {
      const restoreFocus = editor.ownerDocument.activeElement === editor;
      writePrompt(editor, prompt, labels, disabled);
      displayed.current = key;
      if (!disabled && restoreFocus) focusPrompt(editor);
    }
  });

  useEffect(() => {
    if (disabled) setMentionMenu(null);
  }, [disabled]);

  function refreshMentionMenu(editor: HTMLElement) {
    if (disabled || composing.current) {
      setMentionMenu(null);
      return;
    }
    const active = findActivePromptMention(editor);
    if (!active || allMentionOptions.length === 0) {
      setMentionMenu(null);
      return;
    }
    const view = editor.ownerDocument.defaultView;
    const viewportWidth = view?.innerWidth ?? 1280;
    const viewportHeight = view?.innerHeight ?? 800;
    const menuWidth = 240;
    const left = Math.max(8, Math.min(active.anchorRect.left, viewportWidth - menuWidth - 8));
    const spaceBelow = viewportHeight - active.anchorRect.bottom;
    const placement = spaceBelow < 220 && active.anchorRect.top > spaceBelow ? "above" : "below";
    const top = placement === "below" ? active.anchorRect.bottom + 6 : active.anchorRect.top - 6;
    setMentionMenu((previous) => {
      if (previous?.query !== active.query) setActiveIndex(0);
      return { range: active.range, query: active.query, left, top, placement };
    });
  }

  function rememberSelection(editor: HTMLElement) {
    const range = captureEditorRange(editor);
    if (range) savedRange.current = range;
  }

  function commit(editor: HTMLElement) {
    const next = readPrompt(editor);
    const nextKey = displayKey(next);
    if (nextKey === displayed.current) return;
    if (onChange(next)) displayed.current = nextKey;
    else {
      writePrompt(editor, prompt, labels, disabled);
      displayed.current = key;
      focusPrompt(editor);
    }
  }

  function removeChip(editor: HTMLElement, chip: HTMLElement) {
    placeCaretBeforeChip(editor, chip);
    chip.remove();
    syncEditorGuards(editor);
    rememberSelection(editor);
    commit(editor);
    refreshMentionMenu(editor);
  }

  function insertMention(
    option: Pick<PromptMentionOption, "referenceId" | "source" | "title">,
    targetRange: Range | null,
  ) {
    const editor = editorRef.current;
    if (!editor || disabled) return;
    const referenceId = option.referenceId ?? canvasId();
    const range = targetRange ?? captureEditorRange(editor) ?? savedRange.current;
    insertChipAtRange(editor, range, referenceId, option.title, disabled);
    const nextPrompt = readPrompt(editor);
    const nextLabels = new Map(labels);
    nextLabels.set(referenceId, option.title);
    const nextKey = JSON.stringify([nextPrompt.segments, [...nextLabels], disabled]);
    setMentionMenu(null);
    setActiveIndex(0);
    if (onInsertReference(option.source, referenceId, nextPrompt)) {
      displayed.current = nextKey;
      rememberSelection(editor);
    } else {
      writePrompt(editor, prompt, labels, disabled);
      displayed.current = key;
      focusPrompt(editor);
    }
  }

  const portalTarget = editorRef.current?.ownerDocument.body ?? null;

  return (
    <div className="rounded-xl border border-border/70 bg-muted/15 focus-within:border-ring/50 focus-within:ring-2 focus-within:ring-ring/20">
      <CanvasPromptInputsBar
        projectId={projectId}
        items={inputItems}
        disabled={disabled}
        maxInputImages={maxInputImages}
        onMention={(item) => insertMention(item, null)}
        onRemove={(referenceId) => {
          setMentionMenu(null);
          onRemoveReference(referenceId);
        }}
      />
      <div className="relative">
        <div
          ref={editorRef}
          role="textbox"
          aria-label="提示词"
          aria-multiline="true"
          aria-placeholder={placeholder}
          aria-readonly={disabled}
          aria-expanded={mentionMenu !== null}
          aria-haspopup="listbox"
          contentEditable={!disabled}
          tabIndex={disabled ? -1 : 0}
          className="nokey peer max-h-36 min-h-16 overflow-y-auto px-3 py-2 text-sm leading-6 wrap-anywhere whitespace-pre-wrap outline-none aria-readonly:opacity-60"
          onCompositionStart={() => {
            composing.current = true;
            setMentionMenu(null);
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            if (!disabled) {
              syncEditorGuards(event.currentTarget);
              rememberSelection(event.currentTarget);
              commit(event.currentTarget);
              refreshMentionMenu(event.currentTarget);
            }
          }}
          onInput={(event) => {
            const nativeEvent = event.nativeEvent;
            const isComposing =
              composing.current || (nativeEvent instanceof InputEvent && nativeEvent.isComposing);
            if (!disabled && !isComposing) {
              syncEditorGuards(event.currentTarget);
              rememberSelection(event.currentTarget);
              commit(event.currentTarget);
              refreshMentionMenu(event.currentTarget);
            }
          }}
          onKeyUp={(event) => {
            if (disabled || composing.current) return;
            rememberSelection(event.currentTarget);
            if (
              event.key === "ArrowLeft" ||
              event.key === "ArrowRight" ||
              event.key === "Home" ||
              event.key === "End"
            )
              refreshMentionMenu(event.currentTarget);
          }}
          onBlur={() => {
            setMentionMenu(null);
          }}
          onKeyDown={(event) => {
            if (disabled || composing.current || event.nativeEvent.isComposing) return;
            if (mentionMenu) {
              if (event.key === "Escape") {
                event.preventDefault();
                setMentionMenu(null);
                return;
              }
              if (event.key === "ArrowDown" && filteredOptions.length > 0) {
                event.preventDefault();
                setActiveIndex((index) => (index + 1) % filteredOptions.length);
                return;
              }
              if (event.key === "ArrowUp" && filteredOptions.length > 0) {
                event.preventDefault();
                setActiveIndex(
                  (index) => (index - 1 + filteredOptions.length) % filteredOptions.length,
                );
                return;
              }
              if (
                (event.key === "Enter" || event.key === "Tab") &&
                highlightedIndex >= 0 &&
                filteredOptions[highlightedIndex]
              ) {
                event.preventDefault();
                insertMention(filteredOptions[highlightedIndex], mentionMenu.range);
                return;
              }
            }
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            const editor = event.currentTarget;
            const selection = editor.ownerDocument.getSelection();
            if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return;
            const { anchorNode, anchorOffset } = selection;
            if (!anchorNode || !editor.contains(anchorNode)) return;

            if (event.key === "Backspace" || event.key === "Delete") {
              const direction = event.key === "Backspace" ? "backward" : "forward";
              const chip = adjacentChip(anchorNode, anchorOffset, direction);
              if (chip) {
                event.preventDefault();
                removeChip(editor, chip);
                return;
              }
              if (isGuardOnlyText(anchorNode)) {
                if (
                  event.key === "Backspace" &&
                  anchorOffset > 0 &&
                  !isChip(anchorNode.previousSibling)
                )
                  setCaret(editor, anchorNode, 0);
                else if (
                  event.key === "Delete" &&
                  anchorOffset < anchorNode.data.length &&
                  !isChip(anchorNode.nextSibling)
                )
                  setCaret(editor, anchorNode, anchorNode.data.length);
              }
              return;
            }

            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              const direction = event.key === "ArrowLeft" ? "backward" : "forward";
              const chip = adjacentChip(anchorNode, anchorOffset, direction);
              if (chip) {
                event.preventDefault();
                if (direction === "backward") placeCaretBeforeChip(editor, chip);
                else placeCaretAfterChip(editor, chip);
                return;
              }
              if (isGuardOnlyText(anchorNode)) {
                if (
                  event.key === "ArrowLeft" &&
                  anchorOffset > 0 &&
                  !isChip(anchorNode.previousSibling)
                )
                  setCaret(editor, anchorNode, 0);
                else if (
                  event.key === "ArrowRight" &&
                  anchorOffset < anchorNode.data.length &&
                  !isChip(anchorNode.nextSibling)
                )
                  setCaret(editor, anchorNode, anchorNode.data.length);
              }
            }
          }}
          onCopy={(event) => {
            const selectedText = event.currentTarget.ownerDocument.getSelection()?.toString() ?? "";
            if (!selectedText.includes(CARET_GUARD)) return;
            event.preventDefault();
            event.clipboardData.setData("text/plain", stripCaretGuard(selectedText));
          }}
          onPaste={(event) => {
            // 使用浏览器原生插入保留撤销行为，粘贴内容一律视为普通文字。
            event.preventDefault();
            const text = stripCaretGuard(event.clipboardData.getData("text/plain"));
            if (!disabled && text)
              event.currentTarget.ownerDocument.execCommand("insertText", false, text);
          }}
          onDrop={(event) => event.preventDefault()}
          onClick={(event) => {
            if (disabled) return;
            const editor = event.currentTarget;
            const target = event.target instanceof Element ? event.target : null;
            const button = target?.closest("button");
            if (button && editor.contains(button)) {
              const chip = button.closest<HTMLElement>("[data-reference-id]");
              if (chip) removeChip(editor, chip);
              return;
            }
            repositionCaretAroundChips(editor, event);
            rememberSelection(editor);
            refreshMentionMenu(editor);
          }}
        />
        {empty ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-3 top-2 text-sm leading-6 text-muted-foreground peer-focus:hidden"
          >
            {placeholder}
          </span>
        ) : null}
      </div>
      {mentionMenu && portalTarget ? (
        <CanvasPromptMentionMenu
          projectId={projectId}
          menu={mentionMenu}
          portalTarget={portalTarget}
          options={filteredOptions}
          highlightedIndex={highlightedIndex}
          onHighlight={setActiveIndex}
          onSelect={(option) => insertMention(option, mentionMenu.range)}
        />
      ) : null}
    </div>
  );
}
