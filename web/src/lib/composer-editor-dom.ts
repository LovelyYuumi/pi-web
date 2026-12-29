import { editorPromptText, type ComposerPrompt, type ComposerTag, type PromptRange } from "./commands";

type CaretPoint = { offsetNode: Node; offset: number };

function resolveCaretPoint(doc: Document, x: number, y: number): CaretPoint | null {
  const nativePoint = doc.caretPositionFromPoint?.(x, y);
  if (nativePoint) {
    return { offsetNode: nativePoint.offsetNode, offset: nativePoint.offset };
  }
  const webkitRange = (
    doc as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  ).caretRangeFromPoint?.(x, y);
  if (webkitRange) {
    return { offsetNode: webkitRange.startContainer, offset: webkitRange.startOffset };
  }
  return null;
}

function getEditorLineRects(editor: HTMLElement): DOMRect[] {
  if (!editor.childNodes.length) return [];
  const doc = editor.ownerDocument;
  const range = doc.createRange();
  range.selectNodeContents(editor);
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
  if (!rects.length) return [];
  // Merge inline fragments belonging to the same visual line into one horizontal span.
  const lines: DOMRect[] = [];
  for (const r of rects) {
    const prev = lines[lines.length - 1];
    if (prev && Math.abs(r.top - prev.top) <= Math.max(4, Math.min(r.height, prev.height) * 0.45)) {
      const left = Math.min(prev.left, r.left);
      const top = Math.min(prev.top, r.top);
      const right = Math.max(prev.right, r.right);
      const bottom = Math.max(prev.bottom, r.bottom);
      lines[lines.length - 1] = new DOMRect(left, top, right - left, bottom - top);
    } else {
      lines.push(new DOMRect(r.left, r.top, r.width, r.height));
    }
  }
  return lines;
}

function collapseToPoint(editor: HTMLElement, selection: Selection, x: number, y: number): boolean {
  const point = resolveCaretPoint(editor.ownerDocument, x, y);
  if (point && editor.contains(point.offsetNode) &&
      (point.offsetNode === editor || point.offsetNode.parentElement?.isContentEditable)) {
    selection.collapse(point.offsetNode, point.offset);
    return true;
  }
  return false;
}

// A click can still arrive when pointerdown/mousedown didn't place a native caret,
// or when clicking inside the editor's outer padding just above/below a character.
// Leave working selections (including drag and double-click) to the browser.
export function recoverPromptCaret(editor: HTMLElement, x: number, y: number) {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (!selection) return;

  const hasInsideSelection =
    doc.activeElement === editor &&
    editor.contains(selection.anchorNode) &&
    editor.contains(selection.focusNode);

  if (hasInsideSelection) {
    // Never disturb range selections created by dragging or double/triple click.
    if (!selection.isCollapsed) return;
    const lines = getEditorLineRects(editor);
    if (!lines.length) return;
    const first = lines[0]!;
    const last = lines[lines.length - 1]!;
    // Clicking in the top padding directly above line 1, or in the slight descender margin
    // directly beneath characters on the last line, snaps the caret to the character at x
    // instead of jumping to index 0 or the very end.
    if (y < first.top && x >= first.left - 4 && x <= first.right + 4) {
      collapseToPoint(editor, selection, Math.max(first.left + 1, Math.min(x, first.right - 1)), (first.top + first.bottom) / 2);
    } else if (y > last.bottom && y <= last.bottom + 12 && x >= last.left - 4 && x <= last.right + 4) {
      collapseToPoint(editor, selection, Math.max(last.left + 1, Math.min(x, last.right - 1)), (last.top + last.bottom) / 2);
    }
    return;
  }

  editor.focus({ preventScroll: true });
  if (doc.activeElement !== editor) return;
  const lines = getEditorLineRects(editor);
  let targetX = x;
  let targetY = y;
  if (lines.length) {
    const first = lines[0]!;
    const last = lines[lines.length - 1]!;
    if (y < first.top && x >= first.left - 4 && x <= first.right + 4) {
      targetX = Math.max(first.left + 1, Math.min(x, first.right - 1));
      targetY = (first.top + first.bottom) / 2;
    } else if (y > last.bottom && y <= last.bottom + 12 && x >= last.left - 4 && x <= last.right + 4) {
      targetX = Math.max(last.left + 1, Math.min(x, last.right - 1));
      targetY = (last.top + last.bottom) / 2;
    }
  }
  if (!collapseToPoint(editor, selection, targetX, targetY)) {
    selection.collapse(editor, editor.childNodes.length);
  }
}

export function readPromptEditor(root: ParentNode): ComposerPrompt {
  const parts: Array<ComposerPrompt[number]> = [];
  const read = (node: Node) => {
    if (node instanceof Text) {
      if (node.data) parts.push(node.data);
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.dataset.promptTag === "image") parts.push({ kind: "image" });
    else if (node.dataset.promptTag === "grill-me") parts.push({ kind: "grill-me" });
    else if (node.dataset.promptTag === "goal") parts.push({ kind: "goal" });
    else if (node.dataset.promptTag === "export") parts.push({ kind: "export" });
    else if (node.dataset.promptTag === "agent") parts.push({ kind: "agent" });
    else if (node.dataset.promptTag === "team") parts.push({ kind: "team" });
    else if (node.dataset.promptTag === "skill" && node.dataset.skill) parts.push({ kind: "skill", name: node.dataset.skill });
    else if (node.tagName === "BR") {
      if (node.nextSibling) parts.push("\n");
    } else {
      // Some browsers wrap pasted or native line breaks in blocks.
      if ((node.tagName === "DIV" || node.tagName === "P") && node.previousSibling) parts.push("\n");
      node.childNodes.forEach(read);
    }
  };
  root.childNodes.forEach(read);
  return parts;
}

export function readPromptSelection(editor: HTMLElement): PromptRange | undefined {
  const selection = editor.ownerDocument.getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) return;
  const selected = selection.getRangeAt(0);
  const prefix = editor.ownerDocument.createRange();
  prefix.setStart(editor, 0);
  const offset = (node: Node, index: number) => {
    prefix.setEnd(node, index);
    return editorPromptText(readPromptEditor(prefix.cloneContents())).length;
  };
  const start = offset(selected.startContainer, selected.startOffset);
  return { start, end: selected.collapsed ? start : offset(selected.endContainer, selected.endOffset) };
}

export function selectPromptEditor(editor: HTMLElement, { start, end }: PromptRange) {
  const position = (offset: number): [Node, number] => {
    for (const [index, node] of Array.from(editor.childNodes).entries()) {
      if (node instanceof Text) {
        if (offset <= node.length) return [node, offset];
        offset -= node.length;
      } else if (node instanceof HTMLElement && node.dataset.promptTag) {
        if (offset <= 1) return [editor, index + offset];
        offset--;
      }
    }
    return [editor, editor.childNodes.length];
  };
  editor.focus();
  const selection = editor.ownerDocument.getSelection();
  selection?.setBaseAndExtent(...position(start), ...position(end));
}

export function fillPromptEditor(editor: HTMLElement, prompt: ComposerPrompt, makeTag: (tag: ComposerTag) => HTMLElement) {
  const fragment = editor.ownerDocument.createDocumentFragment();
  for (const part of prompt) fragment.append(typeof part === "string" ? part : makeTag(part));
  const tail = prompt.at(-1);
  if (typeof tail === "string" && tail.endsWith("\n")) fragment.append(editor.ownerDocument.createElement("br"));
  editor.replaceChildren(fragment);
}
