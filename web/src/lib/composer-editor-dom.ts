import { editorPromptText, type ComposerPrompt, type ComposerTag, type PromptRange } from "./commands";

// A click can still arrive when pointerdown/mousedown didn't place a native caret.
// Leave working selections (including drag and double-click) to the browser.
export function recoverPromptCaret(editor: HTMLElement, x: number, y: number) {
  const doc = editor.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || (doc.activeElement === editor && editor.contains(selection.anchorNode) &&
      editor.contains(selection.focusNode))) return;

  const point = doc.caretPositionFromPoint?.(x, y);
  editor.focus({ preventScroll: true });
  if (doc.activeElement !== editor) return;
  if (point && editor.contains(point.offsetNode) &&
      (point.offsetNode === editor || point.offsetNode.parentElement?.isContentEditable)) {
    selection.collapse(point.offsetNode, point.offset);
  } else {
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
