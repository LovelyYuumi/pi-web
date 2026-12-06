import type { ComponentChildren, JSX } from "preact";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
export type ButtonSize = "xs" | "sm" | "md" | "lg";

export interface ButtonProps extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "size"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  type = "button",
  ...rest
}: ButtonProps) {
  const sizeClass = size === "md" ? "" : `ui-btn-${size}`;
  return (
    <button
      type={type}
      class={`ui-btn ui-btn-${variant} ${sizeClass} ${className}`.trim()}
      {...rest}
    />
  );
}

export interface IconButtonProps extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "size"> {
  size?: "xs" | "sm" | "md";
  active?: boolean;
}

export function IconButton({
  size = "md",
  active = false,
  className = "",
  type = "button",
  ...rest
}: IconButtonProps) {
  const sizeClass = size === "md" ? "" : `ui-icon-btn-${size}`;
  return (
    <button
      type={type}
      class={`ui-icon-btn ${sizeClass} ${active ? "is-on" : ""} ${className}`.trim()}
      {...rest}
    />
  );
}

export type Tone = "neutral" | "accent" | "success" | "warn" | "danger";

export function Badge({
  tone = "neutral",
  sm = false,
  className = "",
  children
}: {
  tone?: Tone;
  sm?: boolean;
  className?: string;
  children?: ComponentChildren;
}) {
  const toneClass = tone === "neutral" ? "" : `ui-badge-${tone}`;
  return (
    <span class={`ui-badge ${toneClass} ${sm ? "ui-badge-sm" : ""} ${className}`.trim()}>
      {children}
    </span>
  );
}

export type DotState = "idle" | "active" | "run" | "wait" | "error" | "off";

export function StatusDot({ state = "idle", className = "" }: { state?: DotState; className?: string }) {
  const stateClass = state === "idle" ? "" : `ui-dot-${state}`;
  return <span class={`ui-dot ${stateClass} ${className}`.trim()} aria-hidden="true" />;
}

export function Kbd({ children, className = "" }: { children?: ComponentChildren; className?: string }) {
  return <span class={`ui-kbd ${className}`.trim()}>{children}</span>;
}

export function FileKind({ kind }: { kind: "M" | "A" | "D" | "R" | "U" | string }) {
  const upper = (kind || "M").toUpperCase().slice(0, 1);
  const mod = upper === "A" ? "a" : upper === "D" ? "d" : upper === "R" ? "r" : upper === "U" || upper === "?" ? "u" : "m";
  return <span class={`ui-kind ui-kind-${mod}`}>{upper === "?" ? "U" : upper}</span>;
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ComponentChildren;
  disabled?: boolean;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  block = false,
  ariaLabel,
  className = ""
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  block?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div
      class={`ui-seg ${block ? "ui-seg-block" : ""} ${className}`.trim()}
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          class="ui-seg-btn"
          aria-pressed={value === opt.value}
          disabled={opt.disabled}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
  className = ""
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      class={`ui-switch ${className}`.trim()}
      onClick={() => onChange(!checked)}
    />
  );
}

export function Section({
  title,
  description,
  actions,
  children,
  className = ""
}: {
  title: ComponentChildren;
  description?: ComponentChildren;
  actions?: ComponentChildren;
  children?: ComponentChildren;
  className?: string;
}) {
  return (
    <section class={`ui-section ${className}`.trim()}>
      <div class="ui-section-head">
        <div>
          <h2 class="ui-section-title">{title}</h2>
          {description ? <p class="ui-section-desc">{description}</p> : null}
        </div>
        {actions ? <div class="ui-btn-group">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function SettingRow({
  label,
  description,
  children,
  className = ""
}: {
  label: ComponentChildren;
  description?: ComponentChildren;
  children?: ComponentChildren;
  className?: string;
}) {
  return (
    <div class={`ui-setting ${className}`.trim()}>
      <div>
        <div class="ui-setting-label">{label}</div>
        {description ? <div class="ui-setting-desc">{description}</div> : null}
      </div>
      <div class="ui-setting-control">{children}</div>
    </div>
  );
}

export function Callout({
  tone = "neutral",
  icon,
  children,
  className = ""
}: {
  tone?: "neutral" | "info" | "warn" | "danger";
  icon?: ComponentChildren;
  children?: ComponentChildren;
  className?: string;
}) {
  const toneClass = tone === "neutral" ? "" : `ui-callout-${tone}`;
  return (
    <div class={`ui-callout ${toneClass} ${className}`.trim()}>
      {icon}
      <div>{children}</div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className = ""
}: {
  icon?: ComponentChildren;
  title: ComponentChildren;
  description?: ComponentChildren;
  action?: ComponentChildren;
  className?: string;
}) {
  return (
    <div class={`ui-empty ${className}`.trim()}>
      {icon ? <span class="ui-empty-icon">{icon}</span> : null}
      <div class="ui-empty-title">{title}</div>
      {description ? <div>{description}</div> : null}
      {action}
    </div>
  );
}
