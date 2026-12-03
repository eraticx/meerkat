import type { CanvasDefinition, CanvasPrompt, CanvasReference } from "@meerkat/protocol";
import { AtSign, ChevronDown, ImageIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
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

/** 在同一个多行输入区编辑文字与引用标签。删除标签只修改提示词。 */
export function CanvasPromptEditor({
  prompt,
  definition,
  nodeId,
  disabled,
  inputsOpen,
  onChange,
  onMention,
  onManageInputs,
}: {
  readonly prompt: CanvasPrompt;
  readonly definition: CanvasDefinition;
  readonly nodeId: string;
  readonly disabled: boolean;
  readonly inputsOpen: boolean;
  readonly onChange: (prompt: CanvasPrompt) => boolean;
  readonly onMention: (source: CanvasReference["source"]) => boolean;
  readonly onManageInputs: () => void;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const displayed = useRef<string | null>(null);
  const composing = useRef(false);
  const focusAfterInsert = useRef(false);
  const references = definition.references.filter((reference) => reference.targetNodeId === nodeId);
  const labels = new Map(
    references.map(({ id, source }) => [
      id,
      source.kind === "node-output"
        ? (definition.nodes.find((node) => node.nodeId === source.nodeId)?.config.title ??
          "已失效引用")
        : source.kind === "asset"
          ? "项目图片"
          : "历史图片",
    ]),
  );
  const connectedNodes = new Set(
    references.flatMap(({ source }) => (source.kind === "node-output" ? [source.nodeId] : [])),
  );
  const availableNodes = definition.nodes.filter(
    (node) =>
      node.nodeId !== nodeId && node.nodeType === "image" && !connectedNodes.has(node.nodeId),
  );
  const placeholder = "描述你想生成或修改的画面…";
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
      if (!disabled && (restoreFocus || focusAfterInsert.current)) focusPrompt(editor);
    }
    focusAfterInsert.current = false;
  });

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
    commit(editor);
  }

  return (
    <div className="rounded-xl border border-border/70 bg-muted/15 focus-within:border-ring/50 focus-within:ring-2 focus-within:ring-ring/20">
      <div className="relative">
        <div
          ref={editorRef}
          role="textbox"
          aria-label="提示词"
          aria-multiline="true"
          aria-placeholder={placeholder}
          aria-readonly={disabled}
          contentEditable={!disabled}
          tabIndex={disabled ? -1 : 0}
          className="peer max-h-36 min-h-16 overflow-y-auto px-3 py-2 text-sm leading-6 wrap-anywhere whitespace-pre-wrap outline-none aria-readonly:opacity-60"
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            if (!disabled) {
              syncEditorGuards(event.currentTarget);
              commit(event.currentTarget);
            }
          }}
          onInput={(event) => {
            const nativeEvent = event.nativeEvent;
            const isComposing =
              composing.current || (nativeEvent instanceof InputEvent && nativeEvent.isComposing);
            if (!disabled && !isComposing) {
              syncEditorGuards(event.currentTarget);
              commit(event.currentTarget);
            }
          }}
          onKeyDown={(event) => {
            if (disabled || composing.current || event.nativeEvent.isComposing) return;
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
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-border/60 px-1.5 py-1">
        <div className="relative max-w-full">
          <AtSign
            aria-hidden="true"
            className="pointer-events-none absolute top-2 left-2 size-3 text-muted-foreground"
          />
          <select
            className="h-7 max-w-full appearance-none rounded-md bg-transparent pr-6 pl-6 text-xs font-medium text-muted-foreground outline-none enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
            aria-label="插入图片引用"
            disabled={disabled || (references.length === 0 && availableNodes.length === 0)}
            value=""
            onChange={(event) => {
              const value = event.target.value;
              if (!value) return;
              const existing = references.find((reference) => reference.id === value);
              focusAfterInsert.current = true;
              if (!onMention(existing?.source ?? { kind: "node-output", nodeId: value }))
                focusAfterInsert.current = false;
            }}
          >
            <option value="" disabled>
              插入图片引用
            </option>
            {references.length > 0 ? (
              <optgroup label="已引用图片">
                {references.map(({ id }) => (
                  <option key={id} value={id}>
                    {labels.get(id)}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {availableNodes.length > 0 ? (
              <optgroup label="画布图片">
                {availableNodes.map((node) => (
                  <option key={node.nodeId} value={node.nodeId}>
                    {node.config.title}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
          <ChevronDown
            aria-hidden="true"
            className="pointer-events-none absolute top-2 right-2 size-3 text-muted-foreground"
          />
        </div>
        {references.length > 0 ? (
          <Button
            size="xs"
            variant="ghost"
            className="text-muted-foreground"
            aria-expanded={inputsOpen}
            title="管理输入图"
            onClick={onManageInputs}
          >
            <ImageIcon />
            输入图 · {references.length} 张
          </Button>
        ) : null}
      </div>
    </div>
  );
}
