import { useEffect, useId, useRef, useState } from "preact/hooks";
import { flushSync } from "preact/compat";
import { uiText } from "../lib/i18n";

export type SessionRowAction = "pin" | "unpin" | "load" | "unload" | "export" | "clone" | "archive" | "delete";

const actions = [
  ["export", "导出原始记录 (.md)"],
  ["clone", "创建会话副本"],
  ["archive", "归档会话"],
  ["delete", "删除会话"]
] as const;

const hasAnchorPositioning = typeof CSS !== "undefined" && CSS.supports("position-area", "block-end span-inline-start");
const hasCommandInvoker = typeof HTMLButtonElement !== "undefined" && "commandForElement" in HTMLButtonElement.prototype;

export function SessionActionMenu({ title, pinned = false, loadAction, onAction }: {
  title: string;
  pinned?: boolean;
  loadAction?: "load" | "unload";
  onAction: (action: SessionRowAction) => Promise<void>;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const enterMenu = useRef<"first" | "last">();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const el = menu.current;
    if (!el) return;
    const onBeforeToggle = (event: Event) => {
      const toggleEvent = event as ToggleEvent;
      if (toggleEvent.newState === "open") flushSync(() => setOpen(true));
    };
    el.addEventListener("beforetoggle", onBeforeToggle);
    return () => el.removeEventListener("beforetoggle", onBeforeToggle);
  }, []);
  const pinEntry: readonly [SessionRowAction, string] = pinned ? ["unpin", "取消置顶"] : ["pin", "置顶会话"];
  const entries = [
    pinEntry,
    ...(loadAction ? ([[loadAction, loadAction === "load" ? "加载会话" : "卸载会话"]] as const) : []),
    ...actions
  ];

  const items = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);

  function handleTriggerKey(event: KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const edge = event.key === "ArrowUp" ? "last" : "first";
    if (menu.current?.matches(":popover-open")) {
      (edge === "first" ? items()[0] : items().at(-1))?.focus();
    } else {
      enterMenu.current = edge;
      trigger.current?.click();
    }
  }

  function handleMenuKey(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      trigger.current?.focus({ preventScroll: true });
      menu.current?.hidePopover();
      return;
    }
    const buttons = items();
    const focused = buttons.findIndex(button => button === event.target);
    let next;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else if (event.key === "ArrowDown") next = (focused + 1) % buttons.length;
    else if (event.key === "ArrowUp") next = (focused - 1 + buttons.length) % buttons.length;
    else return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  function positionFallback(panel: HTMLDivElement, button: HTMLButtonElement) {
    const anchor = button.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    const viewport = document.documentElement;
    panel.style.left = Math.max(4, Math.min(anchor.right - bounds.width, viewport.clientWidth - bounds.width - 4)) + "px";
    panel.style.top = Math.max(4, anchor.bottom + bounds.height + 8 > viewport.clientHeight
      ? anchor.top - bounds.height - 4 : anchor.bottom + 4) + "px";
  }

  return <>
    <button ref={trigger} id={id} type="button" class="tree-session-menu"
      aria-haspopup="menu" aria-controls={id + "-menu"} aria-expanded={open} aria-disabled={pending}
      aria-label={uiText("管理会话 {0}", title)}
      {...(hasCommandInvoker ? { commandfor: id + "-menu", command: "toggle-popover" } : { popovertarget: id + "-menu" })}
      onClick={(event) => {
        if (pending) {
          event.preventDefault();
          return;
        }
        if (!menu.current?.matches(":popover-open")) {
          enterMenu.current ??= event.detail === 0 ? "first" : undefined;
          event.currentTarget.focus({ preventScroll: true });
        }
      }}
      onKeyDown={handleTriggerKey}>
      <span aria-hidden="true">···</span>
    </button>
    <div ref={menu} id={id + "-menu"} popover="auto" class="session-action-menu" role="menu" aria-labelledby={id}
      onToggle={(event) => {
        const isOpen = event.currentTarget.matches(":popover-open");
        setOpen(isOpen);
        if (isOpen && trigger.current) {
          if (!hasAnchorPositioning) positionFallback(event.currentTarget, trigger.current);
          if (enterMenu.current) (enterMenu.current === "first" ? items()[0] : items().at(-1))?.focus();
        }
        enterMenu.current = undefined;
      }}
      onKeyDown={handleMenuKey}
      onFocusOut={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)
          && event.relatedTarget !== trigger.current) event.currentTarget.hidePopover();
      }}>
      {open && entries.map(([action, label]) => (
        <button key={action} type="button" role="menuitem" tabIndex={-1} class={action === "delete" ? "danger" : undefined}
          onClick={() => {
            trigger.current?.focus({ preventScroll: true });
            menu.current?.hidePopover();
            setPending(true);
            void onAction(action).finally(() => setPending(false));
          }}>{uiText(label)}</button>
      ))}
    </div>
  </>;
}
