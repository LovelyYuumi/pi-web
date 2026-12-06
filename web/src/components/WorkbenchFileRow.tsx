import type { ComponentChildren } from "preact";
import { useId, useRef, useState } from "preact/hooks";
import { uiText } from "../lib/i18n";
import { revealAriaLabel, revealMenuLabel, useFileManagerKind } from "../lib/platform";
import { CopyIcon, FileCodeIcon, FolderIcon, PencilIcon, PlusIcon } from "./Icons";

const hasPopover =
  typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";
const hasFocusgroup =
  typeof HTMLElement !== "undefined" && "focusGroup" in HTMLElement.prototype;

interface WorkbenchFileRowProps {
  name: string;
  kind: "file" | "dir";
  absolutePath: string;
  relPath: string;
  chatMention?: string;
  children: ComponentChildren;
  onReveal: () => Promise<void>;
  onCopyPath: (value: string, mode: "absolute" | "relative") => Promise<void>;
  onAddToChat?: () => void;
  onEditFile?: () => void;
}

export function WorkbenchFileRow({
  name,
  kind,
  absolutePath,
  relPath,
  chatMention,
  children,
  onReveal,
  onCopyPath,
  onAddToChat,
  onEditFile
}: WorkbenchFileRowProps) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);
  const restoreFocusOnCloseRef = useRef(false);
  const rightPointerDownRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const rightPointerDownAtRef = useRef(0);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const fileManager = useFileManagerKind();

  function positionAndOpenMenu(
    coords?: { x: number; y: number },
    focusFirst = true,
    restoreFocusOnClose = false
  ) {
    const panel = menu.current;
    const anchor = trigger.current?.getBoundingClientRect();
    if (!panel || !anchor || pending) return;
    restoreFocusOnCloseRef.current = restoreFocusOnClose;
    if (!panel.matches(":popover-open")) {
      panel.showPopover();
    }
    const { width, height } = panel.getBoundingClientRect();
    const viewport = document.documentElement;
    const left = coords ? coords.x : anchor.right - width;
    const below = coords ? coords.y : anchor.bottom + 4;
    const top =
      below + height + 6 > viewport.clientHeight
        ? (coords ? coords.y : anchor.top) - height - 4
        : below;
    panel.style.left = `${Math.max(6, Math.min(left, viewport.clientWidth - width - 6))}px`;
    panel.style.top = `${Math.max(6, top)}px`;
    if (focusFirst) {
      firstItem.current?.focus({ preventScroll: true });
    }
  }

  function closeMenu(restoreFocus = false) {
    restoreFocusOnCloseRef.current = restoreFocus;
    if (menu.current?.matches(":popover-open")) {
      menu.current.hidePopover();
    }
    if (restoreFocus) {
      trigger.current?.focus({ preventScroll: true });
    }
  }

  async function reveal() {
    closeMenu(false);
    setPending(true);
    try {
      await onReveal();
    } finally {
      setPending(false);
    }
  }

  const handleGroupKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === "Tab") {
      closeMenu(false);
      return;
    }
    if (hasFocusgroup) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const group = groupRef.current;
    if (!group) return;
    const items = Array.from(group.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    if (items.length === 0) return;
    const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement);
    const nextIdx =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : activeIdx < 0
            ? event.key === "ArrowUp"
              ? items.length - 1
              : 0
            : (activeIdx + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
    event.preventDefault();
    event.stopPropagation();
    items[nextIdx]?.focus({ preventScroll: true });
  };

  const focusHoveredItem = (event: PointerEvent) => {
    const btn = event.currentTarget as HTMLButtonElement | null;
    if (!btn || btn.disabled) return;
    if (document.activeElement !== btn) {
      btn.focus({ preventScroll: true });
    }
  };

  const itemRole = hasFocusgroup ? undefined : "menuitem";

  return (
    <div
      class="wb-tree-item"
      draggable={kind === "file"}
      onDragStart={
        kind === "file"
          ? (event) => {
              const mention = chatMention || (/\s/.test(relPath) ? `@${JSON.stringify(relPath)}` : `@${relPath}`);
              event.dataTransfer?.setData(
                "application/x-pi-studio-file",
                JSON.stringify({ relPath, name, mention })
              );
              event.dataTransfer?.setData("text/plain", mention);
            }
          : undefined
      }
      onPointerDown={
        hasPopover
          ? (event) => {
              if (menu.current?.contains(event.target as Node)) return;
              if (event.button === 2 || (event.button === 0 && event.ctrlKey)) {
                event.stopPropagation();
                rightPointerDownRef.current = true;
                rightPointerDownAtRef.current = Date.now();
                if (event.button === 0 && event.ctrlKey) {
                  suppressNextClickRef.current = true;
                }
              }
            }
          : undefined
      }
      onPointerCancel={
        hasPopover
          ? () => {
              rightPointerDownRef.current = false;
              suppressNextClickRef.current = false;
            }
          : undefined
      }
      onClickCapture={
        hasPopover
          ? (event) => {
              if (menu.current?.contains(event.target as Node)) return;
              if (suppressNextClickRef.current || event.ctrlKey) {
                suppressNextClickRef.current = false;
                event.preventDefault();
                event.stopPropagation();
              }
            }
          : undefined
      }
      onContextMenu={
        hasPopover
          ? (event) => {
              if (menu.current?.contains(event.target as Node)) return;
              event.preventDefault();
              event.stopPropagation();
              const recentPointer = Date.now() - rightPointerDownAtRef.current < 500;
              if (!recentPointer && !menu.current?.matches(":popover-open")) {
                if (event.clientX || event.clientY) {
                  positionAndOpenMenu({ x: event.clientX, y: event.clientY }, true, false);
                } else {
                  positionAndOpenMenu(undefined, true, true);
                }
              }
            }
          : undefined
      }
      onPointerUp={
        hasPopover
          ? (event) => {
              if (menu.current?.contains(event.target as Node)) return;
              const isSecondary = event.button === 2 || (event.button === 0 && event.ctrlKey);
              const startedOnRow = rightPointerDownRef.current;
              rightPointerDownRef.current = false;
              if (!isSecondary || !startedOnRow) return;
              event.stopPropagation();
              rightPointerDownAtRef.current = Date.now();
              positionAndOpenMenu({ x: event.clientX, y: event.clientY }, true, false);
            }
          : undefined
      }
      onKeyDown={
        hasPopover
          ? (event) => {
              if (menu.current?.contains(event.target as Node)) return;
              if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                event.preventDefault();
                positionAndOpenMenu(undefined, true, true);
              }
            }
          : undefined
      }
    >
      {children}
      <button
        ref={trigger}
        id={id}
        type="button"
        class="wb-tree-more"
        aria-haspopup={hasPopover ? "menu" : undefined}
        aria-expanded={hasPopover ? open : undefined}
        aria-controls={hasPopover ? `${id}-menu` : undefined}
        aria-disabled={pending}
        aria-label={hasPopover ? uiText("{0} 的文件操作", name) : revealAriaLabel(fileManager, name)}
        onKeyDown={
          hasPopover
            ? (event) => {
                if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  positionAndOpenMenu(undefined, true, true);
                }
              }
            : undefined
        }
        onClick={() => {
          if (pending) return;
          if (!hasPopover) void reveal();
          else if (menu.current?.matches(":popover-open")) closeMenu(false);
          else positionAndOpenMenu(undefined, false, false);
        }}
      >
        <span aria-hidden="true">···</span>
      </button>

      {hasPopover ? (
        <div
          ref={menu}
          id={`${id}-menu`}
          popover="auto"
          class="session-action-menu wb-tree-menu"
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onToggle={(event) => {
            const nextOpen = event.currentTarget.matches(":popover-open");
            setOpen(nextOpen);
            if (!nextOpen && restoreFocusOnCloseRef.current) {
              restoreFocusOnCloseRef.current = false;
              trigger.current?.focus({ preventScroll: true });
            }
          }}
        >
          <div
            ref={groupRef}
            class="wb-tree-menu-group"
            {...(hasFocusgroup ? ({ focusgroup: "menu nomemory" } as Record<string, string>) : {})}
            role={hasFocusgroup ? undefined : "menu"}
            aria-labelledby={id}
            onKeyDown={handleGroupKeyDown}
          >
            <button
              type="button"
              ref={firstItem}
              role={itemRole}
              onPointerMove={focusHoveredItem}
              onClick={() => void reveal()}
            >
              <FolderIcon size={14} />
              <span>{revealMenuLabel(fileManager)}</span>
            </button>

            {kind === "file" && onEditFile ? (
              <button
                type="button"
                role={itemRole}
                onPointerMove={focusHoveredItem}
                onClick={() => {
                  closeMenu(false);
                  onEditFile();
                }}
              >
                <PencilIcon size={14} />
                <span>{uiText("编辑文件")}</span>
              </button>
            ) : null}

            <hr class="wb-menu-sep" />

            <button
              type="button"
              role={itemRole}
              onPointerMove={focusHoveredItem}
              onClick={() => {
                closeMenu(false);
                void onCopyPath(absolutePath, "absolute");
              }}
            >
              <CopyIcon size={14} />
              <span>{uiText("复制路径")}</span>
            </button>

            {relPath ? (
              <button
                type="button"
                role={itemRole}
                onPointerMove={focusHoveredItem}
                onClick={() => {
                  closeMenu(false);
                  void onCopyPath(relPath, "relative");
                }}
              >
                <FileCodeIcon size={14} />
                <span>{uiText("复制相对路径")}</span>
              </button>
            ) : null}

            {onAddToChat ? (
              <>
                <hr class="wb-menu-sep" />
                <button
                  type="button"
                  role={itemRole}
                  onPointerMove={focusHoveredItem}
                  onClick={() => {
                    closeMenu(false);
                    onAddToChat();
                  }}
                >
                  <PlusIcon size={14} />
                  <span>{uiText("添加到聊天")}</span>
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
