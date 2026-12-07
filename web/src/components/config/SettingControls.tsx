import type { ComponentChildren, ComponentType } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { CheckIcon, UndoIcon } from "../Icons";
import { PathText } from "../ui";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

interface ConfigBlockProps {
  title: string;
  icon: ComponentType<{ size?: number }>;
  description?: string;
  badge?: ComponentChildren;
  actions?: ComponentChildren;
  children?: ComponentChildren;
}

interface SectionHeadingProps extends Omit<ConfigBlockProps, "icon" | "children"> {
  icon: ComponentChildren;
  level?: "h2" | "h3";
}

function SectionHeading({ title, icon, description, badge, actions, level: Heading = "h2" }: SectionHeadingProps) {
  return (
    <header class="cfg-section-header">
      <span class="cfg-section-icon" aria-hidden="true">{icon}</span>
      <div class="cfg-section-heading">
        <div class="cfg-section-title-row"><Heading>{title}</Heading>{badge}</div>
        {description && <p>{description}</p>}
      </div>
      {actions && <div class="cfg-section-actions">{actions}</div>}
    </header>
  );
}

export function ConfigBlock({ icon: Icon, children, ...heading }: ConfigBlockProps) {
  return (
    <section class="cfg-section">
      <SectionHeading {...heading} icon={<Icon size={21} />} />
      {children && <div class="cfg-section-body">{children}</div>}
    </section>
  );
}

interface ConfigGroupProps extends ConfigBlockProps {
  bare?: boolean;
}

export function ConfigGroup({ bare = false, children, ...heading }: ConfigGroupProps) {
  return (
    <ConfigBlock {...heading}>
      <div class={bare ? "cfg-group-body is-bare" : "cfg-inset-list"}>{children}</div>
    </ConfigBlock>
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
  status?: string;
  onChange: (checked: boolean) => void;
}

export function ToggleSwitch({ checked, disabled = false, ariaLabel, status, onChange }: ToggleSwitchProps) {
  return (
    <label class="cfg-switch-control">
      {status && <span class="cfg-switch-status" role="status">{status}</span>}
      <input
        type="checkbox" role="switch" class="cfg-switch-input" aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={event => {
          const next = event.currentTarget.checked;
          // The owner may decline a confirmation or wait for a write to finish.
          event.currentTarget.checked = checked;
          onChange(next);
        }}
        onKeyDown={event => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.click();
          }
        }}
      />
    </label>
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
      if (e.defaultPrevented) return;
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
  return (
    <PathText
      path={path}
      maxChars={62}
      copyable
      copyLabel={uiText("复制路径")}
      copiedLabel={uiText("已复制路径")}
    />
  );
}

interface ConfigEmptyStateProps {
  level?: "h2" | "h3";
  icon: ComponentChildren;
  title: string;
  description: string;
  actions?: ComponentChildren;
  children?: ComponentChildren;
}

export function ConfigEmptyState({ icon, title, description, actions, children, level }: ConfigEmptyStateProps) {
  return (
    <section class="cfg-empty-stage">
      <SectionHeading icon={icon} title={title} description={description} actions={actions} level={level} />
      {children}
    </section>
  );
}
