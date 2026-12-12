import { FIELD_HINTS } from "./settings-search";
import { createContext, type ComponentChildren, type ComponentType } from "preact";
import { createPortal } from "preact/compat";
import { useContext, useEffect, useId, useRef } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { ChevronDownIcon, CheckIcon, HelpCircleIcon, WarningIcon } from "../Icons";
import { PathText } from "../ui";
import type { AutoSaveStatus } from "./useAutoSave";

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
    <section class="cfg-section" data-setting={heading.title}>
      <SectionHeading {...heading} icon={<Icon size={21} />} />
      {children && <div class="cfg-section-body">{children}</div>}
    </section>
  );
}

interface ConfigGroupProps extends ConfigBlockProps {
  bare?: boolean;
  collapsible?: boolean;
}

export function ConfigGroup({ bare = false, collapsible, children, ...heading }: ConfigGroupProps) {
  if (collapsible) {
    const Icon = heading.icon;
    return <details class="cfg-fold" data-setting={heading.title}>
      <summary>
        <Icon size={18} />
        <span><strong>{heading.title}</strong>{heading.description && <small>{heading.description}</small>}</span>
        {heading.badge}<ChevronDownIcon size={15} class="cfg-fold-chevron" />
      </summary>
      <div class="cfg-section-body"><div class="cfg-inset-list">{children}</div></div>
    </details>;
  }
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
  help?: string;
  badge?: ComponentChildren;
  control: ComponentChildren;
  vertical?: boolean;
}

export function SettingHelp({ label, text }: { label: string; text: string }) {
  return <button type="button" class="cfg-setting-help" aria-label={uiText("{0}说明", label)}
    aria-expanded="false" data-tooltip={text} data-tooltip-activate>
    <HelpCircleIcon size={15} />
  </button>;
}

export function SettingRow({ label, keyName, description, help, badge, control, vertical = false }: SettingRowProps) {
  const id = useId();
  const hint = description || (keyName && FIELD_HINTS[keyName] ? uiText(FIELD_HINTS[keyName]) : undefined);
  return (
    <div data-setting={label} role="group" aria-labelledby={id} aria-describedby={hint ? id + "-hint" : undefined}
      class={`cfg-setting-row ${vertical ? "is-vertical" : ""}`}>
      <div class="cfg-setting-info">
        <div class="cfg-setting-label-line">
          <span id={id} class="cfg-setting-label">{label}</span>
          {help ? <SettingHelp label={label} text={help} /> : null}
          {keyName ? <code class="cfg-key-chip">{keyName}</code> : null}
          {badge}
        </div>
        {hint && <p id={id + "-hint"} class="cfg-setting-desc">{hint}</p>}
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

interface SettingOptionsProps<Value extends string> {
  value: Value;
  options: readonly { id: Value; label: string }[];
  ariaLabel: string;
  onChange: (next: Value) => void;
}

export function SettingOptions<Value extends string>({ value, options, ariaLabel, onChange }: SettingOptionsProps<Value>) {
  const name = useId();
  return <fieldset class="cfg-tristate" role="radiogroup">
    <legend class="sr-only">{ariaLabel}</legend>
    {options.map(option => <label key={option.id} class={`cfg-tristate-btn cfg-tristate-option${value === option.id ? " is-active" : ""}`}>
      <input class="sr-only" type="radio" name={name} value={option.id} checked={value === option.id}
        onChange={() => onChange(option.id)} />
      {option.label}
    </label>)}
  </fieldset>;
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
  const options = [
    { id: "", label: defaultLabel },
    { id: "true", label: trueLabel },
    { id: "false", label: falseLabel }
  ];
  return <SettingOptions {...{ value, options, ariaLabel, onChange }} />;
}

interface SaveActionsProps {
  dirtyCount: number;
  showWhenClean?: boolean;
  showStatus?: boolean;
  scopeText: string;
  saving: boolean;
  saveLabel: string;
  onReset: () => void;
  onSave: () => void;
}

interface SaveButtonProps {
  label: string;
  saving: boolean;
  onSave: () => void;
  shortcutEnabled?: boolean;
}

export function SaveButton({ label, saving, onSave, shortcutEnabled = true }: SaveButtonProps) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!shortcutEnabled) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey) ||
          event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
      if (!button.current || button.current.closest("[hidden]") || document.querySelector("dialog[open]:not(.askq-dock)")) return;
      event.preventDefault();
      if (!saving && !event.repeat) onSave();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onSave, saving, shortcutEnabled]);

  return <button ref={button} type="button" class="btn-primary btn-sm cfg-save-submit" onClick={onSave} disabled={saving}
    aria-keyshortcuts={shortcutEnabled ? (IS_MAC ? "Meta+S" : "Control+S") : undefined}
    title={shortcutEnabled ? `${label} (${IS_MAC ? "⌘S" : "Ctrl+S"})` : undefined}>
    <CheckIcon size={14} /><span>{saving ? uiText("保存中…") : label}</span>
  </button>;
}

export function SaveActions({
  dirtyCount,
  showWhenClean = false,
  showStatus = true,
  scopeText,
  saving,
  saveLabel,
  onReset,
  onSave
}: SaveActionsProps) {
  const dirty = dirtyCount > 0;
  if (!dirty && !showWhenClean) return null;

  return (
    <div class="cfg-save-actions" role="group" aria-label={uiText("将保存到 {0}", scopeText)}>
      {dirty && showStatus && <span class="cfg-save-status" role="status">
        <span class="ui-dot ui-dot-wait" aria-hidden="true" />
        {dirtyCount === 1 ? uiText("未保存") : uiText("{0} 项未保存", dirtyCount)}
      </span>}
      {dirty && <button type="button" class="btn-ghost-sm" disabled={saving}
        onClick={onReset}>{uiText("放弃更改")}</button>}
      <SaveButton label={saveLabel} saving={saving} onSave={onSave} />
    </div>
  );
}

export const PageSaveTarget = createContext<HTMLDivElement | null>(null);

export function PageSaveActions({ active, ...props }: SaveActionsProps & { active: boolean }) {
  const target = useContext(PageSaveTarget);
  if (!active) return null;
  const actions = <SaveActions {...props} />;
  return target ? createPortal(actions, target) : actions;
}

export interface AutoSaveStatusProps {
  active: boolean;
  status: AutoSaveStatus;
  scopeText: string;
  errorMessage?: string;
  onRetry?: () => void;
  onReset?: () => void;
}

export function PageAutoSaveStatus({
  active,
  status,
  scopeText,
  errorMessage,
  onRetry,
  onReset
}: AutoSaveStatusProps) {
  const target = useContext(PageSaveTarget);
  if (!active || status === "idle") return null;

  const content = (
    <div class="cfg-save-actions cfg-autosave-pill" role="status" aria-label={uiText("自动保存到 {0}", scopeText)}>
      {status === "pending" || status === "saving" ? (
        <span class="cfg-save-status">
          <span class="ui-dot ui-dot-wait" aria-hidden="true" />
          <span>{uiText("自动保存中…")}</span>
        </span>
      ) : status === "saved" ? (
        <span class="cfg-save-receipt">
          <CheckIcon size={13} />
          <span>{uiText("已自动保存")}</span>
        </span>
      ) : status === "error" ? (
        <>
          <span class="cfg-save-status is-error" title={errorMessage}>
            <WarningIcon size={13} />
            <span>{uiText("保存失败")}</span>
          </span>
          {onRetry ? (
            <button type="button" class="btn-secondary btn-sm" onClick={onRetry}>
              {uiText("重试")}
            </button>
          ) : null}
          {onReset ? (
            <button type="button" class="btn-ghost-sm" onClick={onReset}>
              {uiText("放弃更改")}
            </button>
          ) : null}
        </>
      ) : null}
    </div>
  );

  return target ? createPortal(content, target) : content;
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
