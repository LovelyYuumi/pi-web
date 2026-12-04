import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { CheckIcon, ChevronDownIcon } from "./Icons";
import "../styles/select.css";

interface Option<Value extends string> {
  value: Value;
  label: string;
  lang?: string;
}

interface SelectProps<Value extends string> {
  id: string;
  label: string;
  value: Value;
  options: readonly Option<Value>[];
  onChange: (value: Value) => void;
  className?: string;
  disabled?: boolean;
}

const supportsPicker = typeof CSS !== "undefined"
  && CSS.supports("appearance", "base-select") && CSS.supports("selector(::picker(select))");

export function Select<Value extends string>(props: SelectProps<Value>) {
  if (!supportsPicker) return <SelectListbox {...props} />;
  const { id, label, value, options, onChange, className, disabled } = props;
  const cls = className ? `studio-select ${className}` : "studio-select";
  return (
    <select id={id} name={id} class={cls} aria-label={label} value={value} disabled={disabled}
      onChange={(event) => {
        const chosen = options[event.currentTarget.selectedIndex];
        if (chosen) onChange(chosen.value);
      }}>
      {options.map(option => <option key={option.value} value={option.value} lang={option.lang}>{option.label}</option>)}
    </select>
  );
}

/** Browsers without a customizable picker use the same menu with select-only combobox semantics. */
function SelectListbox<Value extends string>({ id, label, value, options, onChange, className, disabled }: SelectProps<Value>) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const search = useRef({ prefix: "", time: 0 });
  const [active, setActive] = useState<number | null>(null);
  const open = active !== null;
  const selected = options.findIndex(option => option.value === value);
  const listId = id + "-options";

  function close() {
    setActive(null);
    search.current.prefix = "";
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
    list.showPopover?.();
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
      list.style.left = Math.max(edge, Math.min(box.left, width - rect.width - edge)) + "px";
      list.style.top = (upward ? box.top - gap - rect.height : box.bottom + gap) + "px";
    };
    place();
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !button.contains(event.target) && !list.contains(event.target)) close();
    };
    const dialog = button.closest("dialog");
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("scroll", dismissOutside, true);
    window.addEventListener("resize", place);
    dialog?.addEventListener("close", close);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("scroll", dismissOutside, true);
      window.removeEventListener("resize", place);
      dialog?.removeEventListener("close", close);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (active === null || !menu.current) return;
    const list = menu.current;
    const item = list.children[active] as HTMLElement | undefined;
    if (!item) return;
    const top = item.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + item.offsetHeight - list.clientHeight;
    }
  }, [active]);

  function handleKey(event: KeyboardEvent) {
    if (event.isComposing || event.ctrlKey || event.metaKey || !options.length) return;
    const { key } = event;
    if (key === "Tab") {
      if (active !== null) choose(active);
      return;
    }
    if (key === "Escape" && !open) return;
    if (key === "Enter" || key === " ") {
      if (active === null) setActive(Math.max(0, selected));
      else choose(active);
    } else if (key === "Escape") {
      close();
    } else if (key === "Home" || key === "End") {
      setActive(key === "Home" ? 0 : options.length - 1);
    } else if (key === "ArrowDown" || key === "ArrowUp") {
      const next = active === null ? Math.max(0, selected) : active + (key === "ArrowDown" ? 1 : -1);
      setActive(Math.max(0, Math.min(options.length - 1, next)));
    } else if (key.length === 1 && !event.altKey) {
      const char = key.toLocaleLowerCase();
      const now = Date.now();
      const prefix = now - search.current.time < 700 ? search.current.prefix + char : char;
      search.current = { prefix, time: now };
      const needle = [...prefix].every(letter => letter === char) ? char : prefix;
      const start = (active ?? selected) + (needle.length === 1 ? 1 : 0);
      for (let offset = 0; offset < options.length; offset++) {
        const index = (Math.max(0, start) + offset) % options.length;
        if (options[index]!.label.toLocaleLowerCase().startsWith(needle)) {
          setActive(index);
          break;
        }
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <>
      <button id={id} ref={trigger} type="button" role="combobox"
        class={className ? `studio-select ${className}` : "studio-select"}
        aria-label={label} aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? listId + "-" + active : undefined}
        disabled={disabled || !options.length} onKeyDown={handleKey}
        onClick={() => {
          trigger.current?.focus({ preventScroll: true });
          if (open) close();
          else setActive(Math.max(0, selected));
        }}>
        <span lang={options[selected]?.lang}>{options[selected]?.label ?? value}</span>
        <ChevronDownIcon size={14} />
      </button>
      {open && (
        <ul ref={menu} id={listId} role="listbox" aria-label={label} class="studio-select-menu" popover="manual">
          {options.map((option, i) => (
            <li id={listId + "-" + i} key={option.value} role="option" lang={option.lang}
              aria-selected={option.value === value} data-active={active === i || undefined}
              onMouseDown={(e) => e.preventDefault()} onClick={() => choose(i)}>
              {option.label}{option.value === value && <CheckIcon size={14} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
