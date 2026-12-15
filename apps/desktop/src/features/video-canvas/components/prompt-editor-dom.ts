import type { CanvasPrompt } from "@meerkat/protocol";

/** 零宽空格仅作为引用标签旁的可编辑光标锚点，读取、保存与复制提示词时都会过滤。 */
export const CARET_GUARD = "\u200B";

export function stripCaretGuard(text: string): string {
  return text.replaceAll(CARET_GUARD, "");
}

export function isChip(node: Node | null | undefined): node is HTMLElement {
  return node instanceof HTMLElement && Boolean(node.dataset["referenceId"]);
}

export function isGuardOnlyText(node: Node | null | undefined): node is Text {
  return node instanceof Text && node.data.length > 0 && stripCaretGuard(node.data) === "";
}

function isEmptyOrGuardText(node: Node | null | undefined): boolean {
  return node instanceof Text && stripCaretGuard(node.data) === "";
}

/** 跳过零宽锚点与空文本节点，查找同层前一个承载实际内容的兄弟节点。 */
function previousMeaningfulSibling(node: Node): ChildNode | null {
  let cursor = node.previousSibling;
  while (cursor && isEmptyOrGuardText(cursor)) cursor = cursor.previousSibling;
  return cursor;
}

/** 跳过零宽锚点与空文本节点，查找同层后一个承载实际内容的兄弟节点。 */
function nextMeaningfulSibling(node: Node): ChildNode | null {
  let cursor = node.nextSibling;
  while (cursor && isEmptyOrGuardText(cursor)) cursor = cursor.nextSibling;
  return cursor;
}

function needsLeadingGuard(chip: HTMLElement): boolean {
  const prev = previousMeaningfulSibling(chip);
  if (!prev) return true;
  if (prev instanceof Text) return stripCaretGuard(prev.data).endsWith("\n");
  return true;
}

function needsTrailingGuard(chip: HTMLElement): boolean {
  const next = nextMeaningfulSibling(chip);
  if (!next) return true;
  if (next instanceof Text) return stripCaretGuard(next.data).startsWith("\n");
  return true;
}

/** 收集编辑区内所有可编辑文本节点，跳过不可编辑的引用标签内部 DOM。 */
function collectEditableTextNodes(parent: Node, out: Text[] = []): Text[] {
  for (const child of parent.childNodes) {
    if (child instanceof Text) out.push(child);
    else if (child instanceof HTMLElement && !isChip(child)) collectEditableTextNodes(child, out);
  }
  return out;
}

/** 将折叠光标设置到指定节点与偏移，必要时先聚焦编辑区。 */
export function setCaret(editor: HTMLElement, node: Node, offset: number) {
  if (editor.ownerDocument.activeElement !== editor) editor.focus();
  const selection = editor.ownerDocument.getSelection();
  if (!selection) return;
  const range = editor.ownerDocument.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** 将光标稳定落到引用标签之后的可编辑文本节点中，避免 WebKit 落在元素边界后回弹。 */
export function placeCaretAfterChip(editor: HTMLElement, chip: HTMLElement) {
  const next = chip.nextSibling;
  if (isGuardOnlyText(next)) {
    setCaret(editor, next, next.data.length);
    return;
  }
  if (next instanceof Text && !stripCaretGuard(next.data).startsWith("\n")) {
    setCaret(editor, next, 0);
    return;
  }
  const guard = editor.ownerDocument.createTextNode(CARET_GUARD);
  chip.after(guard);
  setCaret(editor, guard, guard.data.length);
}

/** 将光标稳定落到引用标签之前的可编辑文本节点中。 */
export function placeCaretBeforeChip(editor: HTMLElement, chip: HTMLElement) {
  const prev = chip.previousSibling;
  if (isGuardOnlyText(prev)) {
    // 若与前一个标签共享锚点，则落在锚点末尾，保持在两个标签之间。
    setCaret(editor, prev, isChip(prev.previousSibling) ? prev.data.length : 0);
    return;
  }
  if (prev instanceof Text && !stripCaretGuard(prev.data).endsWith("\n")) {
    setCaret(editor, prev, prev.data.length);
    return;
  }
  const guard = editor.ownerDocument.createTextNode(CARET_GUARD);
  chip.before(guard);
  setCaret(editor, guard, 0);
}

/**
 * 维护引用标签边界的零宽光标锚点：
 * - 文本节点已混入真实文字时剥离零宽字符，避免多余的方向键与退格停顿；
 * - 标签在行首、行尾、换行旁或连续标签之间缺少同行文字时补齐锚点；
 * - 清理孤立或重复锚点，并保持当前折叠光标位置稳定。
 */
export function syncEditorGuards(editor: HTMLElement) {
  const document = editor.ownerDocument;
  const selection = document.getSelection();
  const collapsedAnchor =
    document.activeElement === editor &&
    selection &&
    selection.rangeCount > 0 &&
    selection.isCollapsed &&
    selection.anchorNode &&
    editor.contains(selection.anchorNode)
      ? { node: selection.anchorNode, offset: selection.anchorOffset }
      : null;
  let caretNode: Node | null = collapsedAnchor?.node ?? null;
  let caretOffset = collapsedAnchor?.offset ?? 0;
  let caretMoved = false;

  for (const textNode of collectEditableTextNodes(editor)) {
    if (!textNode.data.includes(CARET_GUARD)) continue;
    const cleaned = stripCaretGuard(textNode.data);
    if (cleaned.length > 0) {
      if (caretNode === textNode) {
        const removedBefore =
          caretOffset - stripCaretGuard(textNode.data.slice(0, caretOffset)).length;
        caretOffset = Math.max(0, caretOffset - removedBefore);
        caretMoved = true;
      }
      textNode.data = cleaned;
    } else if (textNode.data.length > 1) {
      if (caretNode === textNode) {
        caretOffset = Math.min(1, caretOffset);
        caretMoved = true;
      }
      textNode.data = CARET_GUARD;
    }
  }

  for (const chip of editor.querySelectorAll<HTMLElement>("[data-reference-id]")) {
    const parent = chip.parentNode;
    if (!parent) continue;
    if (needsLeadingGuard(chip) && !isGuardOnlyText(chip.previousSibling)) {
      const chipIndex = Array.prototype.indexOf.call(parent.childNodes, chip);
      const prevSibling = chip.previousSibling;
      const guard = document.createTextNode(CARET_GUARD);
      chip.before(guard);
      if (
        (caretNode === parent && caretOffset === chipIndex) ||
        (prevSibling instanceof Text && prevSibling.data === "" && caretNode === prevSibling)
      ) {
        caretNode = guard;
        caretOffset = isChip(prevSibling?.previousSibling ?? guard.previousSibling) ? 1 : 0;
        caretMoved = true;
      } else if (caretNode === parent && caretOffset > chipIndex) {
        caretOffset += 1;
        caretMoved = true;
      }
    }
    if (needsTrailingGuard(chip) && !isGuardOnlyText(chip.nextSibling)) {
      const chipIndex = Array.prototype.indexOf.call(parent.childNodes, chip);
      const nextSibling = chip.nextSibling;
      const guard = document.createTextNode(CARET_GUARD);
      chip.after(guard);
      if (
        (caretNode === parent && caretOffset === chipIndex + 1) ||
        (nextSibling instanceof Text && nextSibling.data === "" && caretNode === nextSibling)
      ) {
        caretNode = guard;
        caretOffset = 1;
        caretMoved = true;
      } else if (caretNode === parent && caretOffset > chipIndex + 1) {
        caretOffset += 1;
        caretMoved = true;
      }
    }
  }

  for (const textNode of collectEditableTextNodes(editor)) {
    if (!isEmptyOrGuardText(textNode)) continue;
    const prev = textNode.previousSibling;
    const next = textNode.nextSibling;
    const needed =
      textNode.data === CARET_GUARD &&
      !isGuardOnlyText(prev) &&
      ((isChip(prev) && needsTrailingGuard(prev)) || (isChip(next) && needsLeadingGuard(next)));
    if (needed) continue;

    const parent = textNode.parentNode;
    if (!parent) continue;
    const index = Array.prototype.indexOf.call(parent.childNodes, textNode);
    if (caretNode === textNode) {
      if (isGuardOnlyText(prev)) {
        caretNode = prev;
        caretOffset = prev.data.length;
      } else if (isGuardOnlyText(next)) {
        caretNode = next;
        caretOffset = isChip(prev) ? next.data.length : 0;
      } else if (next instanceof Text && !isEmptyOrGuardText(next)) {
        caretNode = next;
        caretOffset = 0;
      } else if (prev instanceof Text && !isEmptyOrGuardText(prev)) {
        caretNode = prev;
        caretOffset = prev.data.length;
      } else {
        caretNode = parent;
        caretOffset = index;
      }
      caretMoved = true;
    } else if (caretNode === parent && index >= 0 && caretOffset > index) {
      caretOffset -= 1;
      caretMoved = true;
    }
    textNode.remove();
    // 浏览器换行生成的空块清理掉孤立锚点后补回 br，避免空行塌陷。
    if (
      parent !== editor &&
      (parent instanceof HTMLDivElement || parent instanceof HTMLParagraphElement) &&
      parent.childNodes.length === 0
    ) {
      parent.append(document.createElement("br"));
      if (caretNode === parent) {
        caretOffset = 0;
        caretMoved = true;
      }
    }
  }

  // 删除换行后的末尾标签时，为保留的尾部换行补齐 br 让空白行继续可见。
  const lastChild = editor.lastChild;
  if (lastChild instanceof Text && lastChild.data.endsWith("\n")) {
    editor.append(document.createElement("br"));
    if (caretNode === lastChild && caretOffset === lastChild.data.length) {
      caretNode = editor;
      caretOffset = editor.childNodes.length - 1;
      caretMoved = true;
    }
  }

  if (caretMoved && caretNode && selection) setCaret(editor, caretNode, caretOffset);
}

/** 判断折叠光标在指定方向上是否紧贴某个引用标签（忽略其旁的零宽锚点）。 */
export function adjacentChip(
  node: Node,
  offset: number,
  direction: "backward" | "forward",
): HTMLElement | null {
  let cursor: Node | null = null;
  if (node instanceof Text) {
    if (isEmptyOrGuardText(node)) {
      cursor = direction === "backward" ? node.previousSibling : node.nextSibling;
    } else if (direction === "backward") {
      if (offset > 0) return null;
      cursor = node.previousSibling;
    } else {
      if (offset < node.data.length) return null;
      cursor = node.nextSibling;
    }
  } else if (node instanceof Element) {
    cursor =
      direction === "backward"
        ? (node.childNodes[offset - 1] ?? null)
        : (node.childNodes[offset] ?? null);
  }
  while (cursor && isEmptyOrGuardText(cursor))
    cursor = direction === "backward" ? cursor.previousSibling : cursor.nextSibling;
  return isChip(cursor) ? cursor : null;
}

/** 读取文本节点指定字符的渲染矩形（兼容 UTF-16 代理对），用于判断是否与标签同行。 */
export function charRect(textNode: Text, index: number): DOMRect | null {
  const code = textNode.data.charCodeAt(index);
  let start = index;
  let end = index + 1;
  if (code >= 0xdc00 && code <= 0xdfff && start > 0) start -= 1;
  else if (code >= 0xd800 && code <= 0xdbff && end < textNode.data.length) end += 1;
  const range = textNode.ownerDocument.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const rect = range.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0 ? rect : null;
}

function hasContentAfterOnSameLine(chip: HTMLElement, chipRect: DOMRect): boolean {
  const next = nextMeaningfulSibling(chip);
  if (!next || next instanceof HTMLBRElement) return false;
  if (next instanceof HTMLDivElement || next instanceof HTMLParagraphElement) return false;
  if (next instanceof Text) {
    const cleaned = stripCaretGuard(next.data);
    if (!cleaned || cleaned.startsWith("\n")) return false;
    let first = 0;
    while (first < next.data.length && next.data[first] === CARET_GUARD) first += 1;
    if (first >= next.data.length) return false;
    const rect = charRect(next, first);
    return rect ? rect.top < chipRect.bottom - 2 : true;
  }
  if (next instanceof HTMLElement) return next.getBoundingClientRect().top < chipRect.bottom - 2;
  return false;
}

function hasContentBeforeOnSameLine(chip: HTMLElement, chipRect: DOMRect): boolean {
  const prev = previousMeaningfulSibling(chip);
  if (!prev || prev instanceof HTMLBRElement) return false;
  if (prev instanceof HTMLDivElement || prev instanceof HTMLParagraphElement) return false;
  if (prev instanceof Text) {
    const cleaned = stripCaretGuard(prev.data);
    if (!cleaned || cleaned.endsWith("\n")) return false;
    let last = prev.data.length - 1;
    while (last >= 0 && prev.data[last] === CARET_GUARD) last -= 1;
    if (last < 0) return false;
    const rect = charRect(prev, last);
    return rect ? rect.bottom > chipRect.top + 2 : true;
  }
  if (prev instanceof HTMLElement) return prev.getBoundingClientRect().bottom > chipRect.top + 2;
  return false;
}

/** 判断编辑器内在该标签之后是否还有文字、其他标签、块级新行或尾部空行。 */
function hasContentAfterInEditor(editor: HTMLElement, chip: HTMLElement): boolean {
  let current: Node | null = chip;
  while (current && current !== editor) {
    let sibling = current.nextSibling;
    while (sibling) {
      if (sibling instanceof Text) {
        if (stripCaretGuard(sibling.data).length > 0) return true;
      } else if (sibling instanceof HTMLBRElement) {
        if (sibling.nextSibling) return true;
      } else if (sibling instanceof HTMLElement) {
        return true;
      }
      sibling = sibling.nextSibling;
    }
    current = current.parentNode;
  }
  return false;
}

/**
 * 单击引用标签或其周围空白区域时修正光标位置，防止 WebKit 回退到标签前或行首。
 * 仅在普通单击且未框选文字时生效，不影响双击选词与拖拽框选。
 */
export function repositionCaretAroundChips(
  editor: HTMLElement,
  click: {
    readonly target: EventTarget | null;
    readonly clientX: number;
    readonly clientY: number;
    readonly detail: number;
  },
) {
  if (click.detail > 1) return;
  const selection = editor.ownerDocument.getSelection();
  if (selection && !selection.isCollapsed) return;

  const target = click.target instanceof Element ? click.target : null;
  const clickedChip = target?.closest<HTMLElement>("[data-reference-id]");
  if (clickedChip && editor.contains(clickedChip)) {
    const rect = clickedChip.getBoundingClientRect();
    if (click.clientX < rect.left + rect.width / 2) placeCaretBeforeChip(editor, clickedChip);
    else placeCaretAfterChip(editor, clickedChip);
    return;
  }

  const chips = [...editor.querySelectorAll<HTMLElement>("[data-reference-id]")];
  const lastChip = chips.at(-1);
  if (!lastChip) return;

  const sameLine = chips
    .map((chip) => ({ chip, rect: chip.getBoundingClientRect() }))
    .filter(({ rect }) => click.clientY >= rect.top - 4 && click.clientY <= rect.bottom + 4);

  if (sameLine.length > 0) {
    for (let index = 0; index < sameLine.length - 1; index += 1) {
      const left = sameLine[index];
      const right = sameLine[index + 1];
      if (
        left &&
        right &&
        nextMeaningfulSibling(left.chip) === right.chip &&
        click.clientX >= left.rect.right &&
        click.clientX <= right.rect.left
      ) {
        placeCaretAfterChip(editor, left.chip);
        return;
      }
    }
    const lastOnLine = sameLine.at(-1);
    if (
      lastOnLine &&
      click.clientX >= lastOnLine.rect.right &&
      !hasContentAfterOnSameLine(lastOnLine.chip, lastOnLine.rect)
    ) {
      placeCaretAfterChip(editor, lastOnLine.chip);
      return;
    }
    const firstOnLine = sameLine[0];
    if (
      firstOnLine &&
      click.clientX <= firstOnLine.rect.left &&
      !hasContentBeforeOnSameLine(firstOnLine.chip, firstOnLine.rect)
    ) {
      placeCaretBeforeChip(editor, firstOnLine.chip);
      return;
    }
    return;
  }

  const lastRect = lastChip.getBoundingClientRect();
  if (click.clientY > lastRect.bottom + 4 && !hasContentAfterInEditor(editor, lastChip))
    placeCaretAfterChip(editor, lastChip);
}

/** 读取浏览器编辑出的换行与引用标签，普通文字（包括 @）始终作为文本保存。 */
export function readPrompt(editor: HTMLElement): CanvasPrompt {
  const segments: CanvasPrompt["segments"] = [];
  let text = "";

  function flushText() {
    if (text) segments.push({ type: "text", text });
    text = "";
  }

  function readChildren(parent: HTMLElement) {
    let startsLine = true;
    let previousBlock = false;
    for (const child of parent.childNodes) {
      const lineBreak = child instanceof HTMLBRElement;
      // 浏览器在空行末尾添加 br 以放置光标，它本身不是提示词中的换行。
      if (lineBreak && !child.nextSibling) continue;
      const isText = child.nodeType === Node.TEXT_NODE;
      const rawValue = child.textContent ?? "";
      const value = isText ? stripCaretGuard(rawValue) : rawValue;
      if (isText && !value) continue;
      const block = child instanceof HTMLDivElement || child instanceof HTMLParagraphElement;
      if (previousBlock || (block && !startsLine)) text += "\n";

      if (lineBreak) text += "\n";
      else if (isText) text += value;
      else if (child instanceof HTMLElement) {
        const referenceId = child.dataset["referenceId"];
        if (referenceId) {
          flushText();
          segments.push({ type: "reference", referenceId });
        } else readChildren(child);
      }
      startsLine = lineBreak || (isText && value.endsWith("\n"));
      previousBlock = block;
    }
  }

  readChildren(editor);
  flushText();
  return { segments };
}

/** 构造单枚不可编辑的引用标签 DOM，供整段重绘与光标处插入复用。 */
export function createReferenceChip(
  document: Document,
  referenceId: string,
  title: string,
  disabled: boolean,
): HTMLSpanElement {
  const label = `@${title}`;
  // 外层使用 inline-block（避免 WebKit 对 contentEditable="false" 的 inline-flex 产生光标定位异常），
  // 内层保留 flex 排版以支持长标题省略与移除按钮对齐。
  const chip = document.createElement("span");
  chip.dataset["referenceId"] = referenceId;
  chip.contentEditable = "false";
  chip.className = "mx-0.5 inline-block max-w-full align-baseline";
  chip.title = label;

  const body = document.createElement("span");
  body.className =
    "flex max-w-full items-center gap-1 rounded-md bg-primary/10 px-1.5 text-xs leading-5 text-primary";

  const caption = document.createElement("span");
  caption.className = "min-w-0 truncate";
  caption.textContent = label;

  const remove = document.createElement("button");
  remove.type = "button";
  remove.disabled = disabled;
  remove.className =
    "size-4 shrink-0 rounded-sm text-center leading-4 after:content-['×'] focus-visible:ring-2 focus-visible:ring-ring/40 enabled:cursor-pointer enabled:hover:bg-primary/15 disabled:opacity-50";
  remove.setAttribute("aria-label", `移除此处 ${label} 提及`);
  remove.title = "移除此处提及";
  body.append(caption, remove);
  chip.append(body);
  return chip;
}

/** 仅将草稿中的引用渲染成独立标签，文字和节点标题均以纯文本写入。 */
export function writePrompt(
  editor: HTMLElement,
  prompt: CanvasPrompt,
  labels: ReadonlyMap<string, string>,
  disabled: boolean,
) {
  const document = editor.ownerDocument;
  const content = document.createDocumentFragment();
  for (const segment of prompt.segments) {
    if (segment.type === "text") {
      if (segment.text) content.append(segment.text);
      continue;
    }
    content.append(
      createReferenceChip(
        document,
        segment.referenceId,
        labels.get(segment.referenceId) ?? "已失效引用",
        disabled,
      ),
    );
  }
  // 末尾存在真实换行时补 br，让最后的空白行可见且可放置光标。
  if (content.lastChild instanceof Text && content.lastChild.data.endsWith("\n"))
    content.append(document.createElement("br"));
  editor.replaceChildren(content);
  syncEditorGuards(editor);
}

/** 聚焦提示词编辑区并将折叠光标放置到目标节点之前或末尾可编辑文本处。 */
export function focusPrompt(editor: HTMLElement, before?: ChildNode) {
  editor.focus();
  if (before && isChip(before)) {
    placeCaretBeforeChip(editor, before);
    return;
  }
  const selection = editor.ownerDocument.getSelection();
  if (!selection) return;
  const range = editor.ownerDocument.createRange();
  const anchor = before ?? (editor.lastChild instanceof HTMLBRElement ? editor.lastChild : null);
  if (anchor) range.setStartBefore(anchor);
  else if (editor.lastChild instanceof Text)
    range.setStart(editor.lastChild, editor.lastChild.data.length);
  else range.setStart(editor, editor.childNodes.length);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}
