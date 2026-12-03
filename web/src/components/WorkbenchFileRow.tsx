import type { ComponentChildren } from "preact";
import { useId, useRef, useState } from "preact/hooks";
import { uiText } from "../lib/i18n";
import { revealAriaLabel, revealMenuLabel, useFileManagerKind } from "../lib/platform";
import { FolderIcon } from "./Icons";

const hasPopover = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";

interface WorkbenchFileRowProps {
  name: string;
  children: ComponentChildren;
  onReveal: () => Promise<void>;
}

export function WorkbenchFileRow({ name, children, onReveal }: WorkbenchFileRowProps) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const item = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const fileManager = useFileManagerKind();

  function openMenu(x?: number, y?: number) {
    const panel = menu.current;
    const anchor = trigger.current?.getBoundingClientRect();
    if (!panel || !anchor || pending) return;
    trigger.current?.focus({ preventScroll: true });
    if (!panel.matches(":popover-open")) panel.showPopover();
    const { width, height } = panel.getBoundingClientRect();
    const viewport = document.documentElement;
    const left = x ?? anchor.right - width;
    const below = y ?? anchor.bottom + 3;
    const top = below + height + 4 > viewport.clientHeight ? (y ?? anchor.top) - height - 3 : below;
    panel.style.left = `${Math.max(4, Math.min(left, viewport.clientWidth - width - 4))}px`;
    panel.style.top = `${Math.max(4, top)}px`;
    item.current?.focus({ preventScroll: true });
  }

  async function reveal() {
    menu.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
    setPending(true);
    try {
      await onReveal();
    } finally {
      setPending(false);
    }
  }

  return (
    <div class="wb-tree-item"
      onContextMenu={hasPopover ? (event) => {
        event.preventDefault();
        if (event.clientX || event.clientY) openMenu(event.clientX, event.clientY);
        else openMenu();
      } : undefined}
      onKeyDown={hasPopover ? (event) => {
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault();
          openMenu();
        }
      } : undefined}>
      {children}
      <button ref={trigger} id={id} type="button" class="wb-tree-more"
        aria-haspopup={hasPopover ? "menu" : undefined}
        aria-expanded={hasPopover ? open : undefined}
        aria-controls={hasPopover ? id + "-menu" : undefined}
        aria-disabled={pending}
        aria-label={hasPopover ? uiText("{0} 的文件操作", name) : revealAriaLabel(fileManager, name)}
        onClick={() => {
          if (pending) return;
          if (!hasPopover) void reveal();
          else if (menu.current?.matches(":popover-open")) menu.current.hidePopover();
          else openMenu();
        }}>
        <span aria-hidden="true">···</span>
      </button>
      {hasPopover ? (
        <div ref={menu} id={id + "-menu"} popover="auto" class="session-action-menu wb-tree-menu"
          role="menu" aria-labelledby={id}
          onToggle={(event) => setOpen(event.currentTarget.matches(":popover-open"))}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              menu.current?.hidePopover();
              trigger.current?.focus({ preventScroll: true });
            }
          }}
          onFocusOut={(event) => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)
              && event.relatedTarget !== trigger.current) event.currentTarget.hidePopover();
          }}>
          <button type="button" ref={item} role="menuitem" onClick={() => void reveal()}>
            <FolderIcon size={14} />{revealMenuLabel(fileManager)}
          </button>
        </div>
      ) : null}
    </div>
  );
}
