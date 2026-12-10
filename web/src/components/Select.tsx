import { Fragment, type ComponentChildren } from "preact";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { CheckIcon, ChevronDownIcon } from "./Icons";
import "../styles/select.css";

export interface SelectOption<Value extends string = string> {
  value: Value;
  label: string;
  lang?: string;
  group?: string;
}

interface SelectProps<Value extends string> {
  id: string;
  label: string;
  value: Value;
  options: readonly SelectOption<Value>[];
  onChange: (value: Value) => void;
  className?: string;
  disabled?: boolean;
  triggerContent?: ComponentChildren;
  tooltip?: string;
  describedBy?: string;
  align?: "start" | "end";
}

const supportsPopover = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;

export function Select<Value extends string>({ id, label, value, options, onChange, className, disabled, triggerContent, tooltip, describedBy, align = "start" }: SelectProps<Value>) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const search = useRef({ prefix: "", time: 0 });
  const [highlight, setHighlight] = useState<Value | null>(null);
  const open = highlight !== null && !disabled && options.length > 0;
  const selected = options.findIndex(option => option.value === value);
  const highlighted = options.findIndex(option => option.value === highlight);
  const active = Math.max(0, highlighted >= 0 ? highlighted : selected);
  const listId = id + "-options";

  function close() {
    setHighlight(null);
    search.current.prefix = "";
  }

  function highlightOption(index: number) {
    setHighlight(options[index]?.value ?? null);
  }

  function choose(index: number) {
    const option = options[index];
    close();
    if (option && option.value !== value) onChange(option.value);
  }

  useLayoutEffect(() => {
    const button = trigger.current;
    const list = menu.current;
    if (!open || !button || !list) return;
    if (supportsPopover) list.showPopover();
    let frame = 0;
    const place = () => {
      const box = button.getBoundingClientRect();
      const edge = 8;
      const gap = 4;
      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      list.style.minWidth = Math.min(box.width, width - 2 * edge) + "px";
      const above = Math.max(0, box.top - gap - edge);
      const below = Math.max(0, height - box.bottom - gap - edge);
      const upward = below < Math.min(list.scrollHeight + 2, 288) && above > below;
      list.style.maxHeight = Math.min(288, upward ? above : below) + "px";
      const rect = list.getBoundingClientRect();
      const left = align === "end" ? box.right - rect.width : box.left;
      list.style.left = Math.max(edge, Math.min(left, width - rect.width - edge)) + "px";
      list.style.top = (upward ? box.top - gap - rect.height : box.bottom + gap) + "px";
    };
    place();
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !button.contains(event.target) && !list.contains(event.target)) close();
    };
    const schedulePlacement = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(button)) schedulePlacement();
    };
    const observer = typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(([entry]) => {
        if (entry && !entry.isIntersecting) close();
      })
      : undefined;
    observer?.observe(button);
    const dialog = button.closest("dialog");
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", schedulePlacement);
    dialog?.addEventListener("close", close);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", schedulePlacement);
      dialog?.removeEventListener("close", close);
      observer?.disconnect();
      if (frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
    };
  }, [open, align]);

  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const list = menu.current;
    const item = list.querySelector<HTMLElement>(`[data-opt-idx="${active}"]`);
    if (!item) return;
    const top = item.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + item.offsetHeight - list.clientHeight;
    }
  }, [active, open]);

  useLayoutEffect(() => {
    if (!open && highlight !== null) close();
  }, [open, highlight]);

  function handleKey(event: KeyboardEvent) {
    if (event.isComposing || event.ctrlKey || event.metaKey || !options.length) return;
    const { key } = event;
    if (key === "Tab") {
      if (open) choose(active);
      return;
    }
    if (key === "Escape" && !open) return;
    if (key === "Enter" || key === " ") {
      if (!open) highlightOption(Math.max(0, selected));
      else choose(active);
    } else if (key === "Escape") {
      close();
    } else if (key === "Home" || key === "End") {
      highlightOption(key === "Home" ? 0 : options.length - 1);
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      if (key === "ArrowUp" && event.altKey && open) choose(active);
      else {
        const next = open ? active + (key === "ArrowDown" ? 1 : -1) : Math.max(0, selected);
        highlightOption(Math.max(0, Math.min(options.length - 1, next)));
      }
    } else if (key.length === 1 && !event.altKey) {
      const char = key.toLocaleLowerCase();
      const now = Date.now();
      const prefix = now - search.current.time < 700 ? search.current.prefix + char : char;
      search.current = { prefix, time: now };
      const needle = [...prefix].every(letter => letter === char) ? char : prefix;
      const start = (open ? active : selected) + (needle.length === 1 ? 1 : 0);
      for (let offset = 0; offset < options.length; offset++) {
        const index = (Math.max(0, start) + offset) % options.length;
        if (options[index]!.label.toLocaleLowerCase().startsWith(needle)) {
          highlightOption(index);
          break;
        }
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const listbox = open ? (
    <ul ref={menu} id={listId} role="listbox" aria-label={label} class="studio-select-menu"
      popover={supportsPopover ? "manual" : undefined}>
      {options.map((option, i) => {
        const prevGroup = i > 0 ? options[i - 1]?.group : undefined;
        const showGroupHeader = Boolean(option.group && option.group !== prevGroup);
        return (
          <Fragment key={option.value}>
            {showGroupHeader ? (
              <li role="presentation" class="studio-select-group">
                {option.group}
              </li>
            ) : null}
            <li id={listId + "-" + i} role="option" lang={option.lang}
              data-opt-idx={i}
              aria-selected={option.value === value} data-active={active === i || undefined}
              onMouseDown={(e) => e.preventDefault()} onClick={() => choose(i)}>
              <span>{option.label}</span>{option.value === value && <CheckIcon size={14} />}
            </li>
          </Fragment>
        );
      })}
    </ul>
  ) : null;

  return (
    <>
      <button id={id} ref={trigger} type="button" role="combobox"
        class={className ? `studio-select ${className}` : "studio-select"}
        data-tooltip={open ? undefined : tooltip} aria-label={label} aria-describedby={describedBy}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? listId + "-" + active : undefined}
        disabled={disabled || !options.length} onKeyDown={handleKey}
        onClick={() => {
          trigger.current?.focus({ preventScroll: true });
          if (open) close();
          else highlightOption(Math.max(0, selected));
        }}>
        {triggerContent ?? <>
          <span lang={options[selected]?.lang} title={options[selected]?.label}>{options[selected]?.label ?? value}</span>
          <ChevronDownIcon size={14} />
        </>}
      </button>
      {listbox && (supportsPopover ? listbox : createPortal(listbox, trigger.current?.closest("dialog") ?? document.body))}
    </>
  );
}
