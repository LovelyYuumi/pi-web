import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { CheckIcon, CopyIcon, UndoIcon } from "../Icons";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

interface ConfigGroupProps {
  title: string;
  description?: string;
  badge?: ComponentChildren;
  actions?: ComponentChildren;
  children: ComponentChildren;
  /** When true, renders children directly on the canvas without an inset-list wrapper (for swatch/font grids). */
  bare?: boolean;
}

export function ConfigGroup({ title, description, badge, actions, children, bare = false }: ConfigGroupProps) {
  return (
    <section class="cfg-group">
      <div class="cfg-group-aside">
        <div class="cfg-group-title-row">
          <h3 class="cfg-group-title">{title}</h3>
          {badge}
        </div>
        {description ? <p class="cfg-group-desc">{description}</p> : null}
        {actions ? <div class="cfg-group-actions">{actions}</div> : null}
      </div>
      <div class={bare ? "cfg-group-body is-bare" : "cfg-group-body cfg-inset-list"}>{children}</div>
    </section>
  );
}

interface ConfigBlockProps {
  title: string;
  description?: string;
  badge?: ComponentChildren;
  actions?: ComponentChildren;
  children: ComponentChildren;
}

export function ConfigBlock({ title, description, badge, actions, children }: ConfigBlockProps) {
  return (
    <section class="cfg-block">
      <div class="cfg-block-head">
        <div class="cfg-block-heading">
          <div class="cfg-group-title-row">
            <h3 class="cfg-block-title">{title}</h3>
            {badge}
          </div>
          {description ? <p class="cfg-block-desc">{description}</p> : null}
        </div>
        {actions ? <div class="cfg-block-actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

interface SettingRowProps {
  label: string;
  keyName?: string;
  description?: string;
  badge?: ComponentChildren;
  control: ComponentChildren;
  vertical?: boolean;
}

export function SettingRow({ label, keyName, description, badge, control, vertical = false }: SettingRowProps) {
  return (
    <div class={`cfg-setting-row ${vertical ? "is-vertical" : ""}`}>
      <div class="cfg-setting-info">
        <div class="cfg-setting-label-line">
          <span class="cfg-setting-label">{label}</span>
          {keyName ? <code class="cfg-key-chip">{keyName}</code> : null}
          {badge}
        </div>
        {description ? <p class="cfg-setting-desc">{description}</p> : null}
      </div>
      <div class="cfg-setting-control">{control}</div>
    </div>
  );
}

interface ToggleSwitchProps {
  checked: boolean;
  disabled?: boolean;
  ariaLabel: string;
  onChange: (checked: boolean) => void;
}

export function ToggleSwitch({ checked, disabled = false, ariaLabel, onChange }: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      class={`cfg-switch ${checked ? "is-on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span class="cfg-switch-thumb" aria-hidden="true" />
    </button>
  );
}

interface TriStateControlProps {
  value: string;
  defaultLabel: string;
  trueLabel?: string;
  falseLabel?: string;
  ariaLabel: string;
  onChange: (next: string) => void;
}

export function TriStateControl({
  value,
  defaultLabel,
  trueLabel = uiText("启用"),
  falseLabel = uiText("关闭"),
  ariaLabel,
  onChange
}: TriStateControlProps) {
  const options: ReadonlyArray<{ id: string; label: string }> = [
    { id: "", label: defaultLabel },
    { id: "true", label: trueLabel },
    { id: "false", label: falseLabel }
  ];
  return (
    <div class="cfg-tristate" role="radiogroup" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id || "default"}
            type="button"
            role="radio"
            aria-checked={active}
            class={`cfg-tristate-btn ${active ? "is-active" : ""}`}
            onClick={() => onChange(opt.id)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

interface DirtySaveBarProps {
  dirtyCount: number;
  showWhenClean?: boolean;
  scopeText: string;
  saving: boolean;
  saveLabel: string;
  onReset: () => void;
  onSave: () => void;
}

export function DirtySaveBar({
  dirtyCount,
  showWhenClean = false,
  scopeText,
  saving,
  saveLabel,
  onReset,
  onSave
}: DirtySaveBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const dirty = dirtyCount > 0;
  const visible = dirty || showWhenClean;

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
        const el = barRef.current;
        if (!el || el.closest("[hidden]") || document.querySelector("dialog[open]:not(.askq-dock)")) return;
        e.preventDefault();
        if (!saving) onSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, saving, onSave]);

  if (!visible) return null;

  return (
    <div ref={barRef} class="cfg-dirty-bar" role="region" aria-live="polite"
      aria-label={dirty ? uiText("未保存的更改") : saveLabel}>
      <div class="cfg-dirty-info">
        {dirty ? <>
          <span class="cfg-dirty-dot" aria-hidden="true" />
          <span class="cfg-dirty-text">
            {uiText("已修改 {0} 项配置", dirtyCount)}
            <span class="cfg-dirty-scope"> · {scopeText}</span>
          </span>
        </> : <span class="cfg-dirty-scope">{uiText("将保存到 {0}", scopeText)}</span>}
      </div>
      <div class="cfg-row-actions">
        {dirty && (
          <button type="button" class="btn-secondary" disabled={saving} onClick={onReset}>
            <UndoIcon size={13} />
            <span>{uiText("放弃更改")}</span>
          </button>
        )}
        <button type="button" class="btn-primary" aria-keyshortcuts={IS_MAC ? "Meta+S" : "Control+S"}
          disabled={saving} onClick={onSave}>
          <CheckIcon size={13} />
          <span>{saving ? uiText("保存中…") : saveLabel}</span>
          <kbd class="cfg-kbd-hint" aria-hidden="true">{IS_MAC ? "⌘S" : "Ctrl+S"}</kbd>
        </button>
      </div>
    </div>
  );
}

interface PathCopyChipProps {
  path: string;
}

export function PathCopyChip({ path }: PathCopyChipProps) {
  const [copied, setCopied] = useState(false);

  return (
    <div class="cfg-path-bar" title={path}>
      <span class="cfg-path-text">{path}</span>
      <button
        type="button"
        class={`cfg-path-copy ${copied ? "is-copied" : ""}`}
        aria-label={uiText("复制路径")}
        data-tooltip={copied ? uiText("已复制路径") : uiText("复制路径")}
        onClick={() => {
          void navigator.clipboard?.writeText(path).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
      </button>
    </div>
  );
}

interface ConfigEmptyStateProps {
  icon: ComponentChildren;
  title: string;
  description: string;
  actions?: ComponentChildren;
  children?: ComponentChildren;
}

export function ConfigEmptyState({ icon, title, description, actions, children }: ConfigEmptyStateProps) {
  return (
    <section class="cfg-empty-stage">
      <div class="cfg-empty-emblem" aria-hidden="true">
        {icon}
      </div>
      <div class="cfg-empty-copy">
        <h3 class="cfg-empty-title">{title}</h3>
        <p class="cfg-empty-desc">{description}</p>
      </div>
      {actions ? <div class="cfg-empty-actions">{actions}</div> : null}
      {children}
    </section>
  );
}
