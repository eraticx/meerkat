import {
  charRect,
  createReferenceChip,
  isChip,
  placeCaretAfterChip,
  stripCaretGuard,
  syncEditorGuards,
} from "./prompt-editor-dom";

/** 光标前正在输入的 @ 查询范围与锚点矩形，用于定位轻量补全浮层。 */
export interface ActivePromptMention {
  readonly range: Range;
  readonly query: string;
  readonly anchorRect: DOMRect;
}

function insideChip(editor: HTMLElement, node: Node | null): boolean {
  let current: Node | null = node;
  while (current && current !== editor) {
    if (isChip(current)) return true;
    current = current.parentNode;
  }
  return false;
}

/** 捕获编辑区当前有效选区的克隆，便于点击外部胶囊后恢复在原光标处插入。 */
export function captureEditorRange(editor: HTMLElement): Range | null {
  const selection = editor.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (
    !editor.contains(range.startContainer) ||
    !editor.contains(range.endContainer) ||
    insideChip(editor, range.startContainer) ||
    insideChip(editor, range.endContainer)
  )
    return null;
  return range.cloneRange();
}

/** 识别光标前处于活动状态的 @ 查询；允许中文后直接输入 @，排除邮箱中的字母数字前缀。 */
export function findActivePromptMention(editor: HTMLElement): ActivePromptMention | null {
  const selection = editor.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return null;
  const { anchorNode, anchorOffset } = selection;
  if (
    !(anchorNode instanceof Text) ||
    !editor.contains(anchorNode) ||
    insideChip(editor, anchorNode)
  )
    return null;
  const beforeCaret = anchorNode.data.slice(0, anchorOffset);
  const atIndex = beforeCaret.lastIndexOf("@");
  if (atIndex === -1) return null;
  const beforeAt = stripCaretGuard(beforeCaret.slice(0, atIndex));
  const prevChar = beforeAt.at(-1);
  if (prevChar && /[A-Za-z0-9]/.test(prevChar)) return null;
  const query = stripCaretGuard(beforeCaret.slice(atIndex + 1));
  if (/\s/.test(query)) return null;

  const range = editor.ownerDocument.createRange();
  range.setStart(anchorNode, atIndex);
  range.setEnd(anchorNode, anchorOffset);
  const rect = range.getBoundingClientRect();
  const anchorRect =
    rect.width > 0 || rect.height > 0
      ? rect
      : (charRect(anchorNode, atIndex) ?? editor.getBoundingClientRect());
  return { range, query, anchorRect };
}

/** 在目标范围（或编辑器末尾）插入引用标签，并稳定将光标落到标签之后。 */
export function insertChipAtRange(
  editor: HTMLElement,
  range: Range | null,
  referenceId: string,
  title: string,
  disabled: boolean,
): HTMLSpanElement {
  const chip = createReferenceChip(editor.ownerDocument, referenceId, title, disabled);
  const validRange =
    range !== null &&
    editor.contains(range.startContainer) &&
    editor.contains(range.endContainer) &&
    !insideChip(editor, range.startContainer) &&
    !insideChip(editor, range.endContainer);
  if (validRange) {
    const target = range.cloneRange();
    target.deleteContents();
    target.insertNode(chip);
  } else {
    const trailingBr = editor.lastChild instanceof HTMLBRElement ? editor.lastChild : null;
    if (trailingBr) editor.insertBefore(chip, trailingBr);
    else editor.append(chip);
  }
  syncEditorGuards(editor);
  placeCaretAfterChip(editor, chip);
  return chip;
}
