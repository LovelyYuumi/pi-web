import { useRef, useState } from "preact/hooks";
import {
  THEME_REGISTRY,
  resolveActiveTheme,
  type AppearancePrefs,
  type ColorSchemePref,
  type PaletteId,
  type ThemeFxOptionKey
} from "../lib/appearance";
import { uiText } from "../lib/i18n";
import { FloatingPopover } from "./FloatingPopover";
import { CheckIcon, MoonIcon, PaletteIcon, SparklesIcon, SunIcon } from "./Icons";

type FxSchemeFilter = "all" | "light" | "dark";

interface ThemeQuickPopoverProps {
  appearance: AppearancePrefs;
  resolvedTheme: "light" | "dark";
  onSelectPalette: (palette: PaletteId) => void;
  onSelectColorScheme: (theme: ColorSchemePref) => void;
  onTogglePrismOption: (key: ThemeFxOptionKey, value: boolean) => void;
}

export function ThemeQuickPopover({
  appearance,
  resolvedTheme,
  onSelectPalette,
  onSelectColorScheme,
  onTogglePrismOption
}: ThemeQuickPopoverProps) {
  const [open, setOpen] = useState(false);
  const [fxFilter, setFxFilter] = useState<FxSchemeFilter>("all");
  const triggerRef = useRef<HTMLButtonElement>(null);

  const active = resolveActiveTheme(appearance, resolvedTheme);
  const isSpecial = active.themeDef.tier === "special";
  const standardThemes = THEME_REGISTRY.filter((t) => t.tier === "standard");
  const specialThemes = THEME_REGISTRY.filter((t) => t.tier === "special");
  const visibleSpecial = specialThemes.filter(
    (t) => fxFilter === "all" || t.schemes.some((s) => s === fxFilter) || t.id === active.palette
  );

  const singleScheme = active.themeDef.schemes.length === 1;
  const effectiveMode: "light" | "dark" | "system" = singleScheme
    ? active.effectiveScheme
    : appearance.theme === "light"
      ? "light"
      : appearance.theme === "dark"
        ? "dark"
        : "system";

  return (
    <div class="theme-quick-wrap">
      <button
        ref={triggerRef}
        type="button"
        class={`ui-icon-btn ui-icon-btn-sm sidebar-prism-btn${isSpecial ? " is-active" : ""}${open ? " is-on" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={uiText("切换主题与明暗模式")}
        data-tooltip={uiText("切换主题与明暗模式")}
        onClick={() => setOpen((v) => !v)}
      >
        {isSpecial ? <SparklesIcon size={14} /> : <PaletteIcon size={14} />}
      </button>

      <FloatingPopover
        open={open}
        anchorRef={triggerRef}
        onClose={() => setOpen(false)}
        preferredSide="up"
        align="start"
        className="theme-quick-popover"
        role="dialog"
        ariaLabel={uiText("主题与明暗模式")}
      >
        <div class="theme-quick-section">
          <div class="theme-quick-label">
            <span>{uiText("明暗模式")}</span>
            {active.themeDef.schemeOnlyHint ? <span class="theme-quick-note">{uiText(active.themeDef.schemeOnlyHint)}</span> : null}
          </div>
          <div class="theme-quick-mode-row" role="group" aria-label={uiText("明暗模式")}>
            <button
              type="button"
              class={`theme-quick-mode-btn${effectiveMode === "light" ? " is-active" : ""}`}
              aria-pressed={effectiveMode === "light"}
              onClick={() => onSelectColorScheme("light")}
            >
              <SunIcon size={12} />
              <span>{uiText("浅色")}</span>
            </button>
            <button
              type="button"
              class={`theme-quick-mode-btn${effectiveMode === "dark" ? " is-active" : ""}`}
              aria-pressed={effectiveMode === "dark"}
              onClick={() => onSelectColorScheme("dark")}
            >
              <MoonIcon size={12} />
              <span>{uiText("深色")}</span>
            </button>
            <button
              type="button"
              class={`theme-quick-mode-btn${effectiveMode === "system" ? " is-active" : ""}`}
              aria-pressed={effectiveMode === "system"}
              onClick={() => onSelectColorScheme("system")}
            >
              <span>{uiText("跟随")}</span>
            </button>
          </div>
        </div>

        <div class="theme-quick-section">
          <div class="theme-quick-label">
            <span>{uiText("基础色板")}</span>
          </div>
          <div class="theme-quick-palette-grid">
            {standardThemes.map((t) => {
              const isSelected = active.palette === t.id;
              const dotColor = (active.effectiveScheme === "light" ? t.swatches.light : t.swatches.dark) ?? t.swatches.dark;
              return (
                <button
                  key={t.id}
                  type="button"
                  class={`theme-quick-palette-btn${isSelected ? " is-active" : ""}`}
                  aria-pressed={isSelected}
                  onClick={() => onSelectPalette(t.id)}
                >
                  <span class="theme-quick-dot" style={{ background: dotColor }} aria-hidden="true" />
                  <span class="theme-quick-palette-name">{uiText(t.label)}</span>
                  {isSelected ? <CheckIcon size={12} /> : null}
                </button>
              );
            })}
          </div>
        </div>

        <div class="theme-quick-section">
          <div class="theme-quick-label">
            <span>{uiText("特效主题")} <span class="theme-quick-count">{specialThemes.length}</span></span>
            <div class="theme-quick-filter" role="group" aria-label={uiText("按明暗筛选特效主题")}>
              {([
                ["all", "全部"],
                ["light", "浅色"],
                ["dark", "深色"]
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  class={`theme-quick-filter-btn${fxFilter === id ? " is-active" : ""}`}
                  aria-pressed={fxFilter === id}
                  onClick={() => setFxFilter(id)}
                >
                  {uiText(label)}
                </button>
              ))}
            </div>
          </div>
          <div class="theme-quick-tile-grid">
            {visibleSpecial.map((t) => {
              const isSelected = active.palette === t.id;
              const variant = t.schemes[0] === "dark" ? "dark" : "light";
              return (
                <button
                  key={t.id}
                  type="button"
                  class={`theme-quick-tile${isSelected ? " is-active" : ""}`}
                  data-theme-card={t.id}
                  data-scheme={variant}
                  aria-pressed={isSelected}
                  data-tooltip={t.description ? uiText(t.description) : undefined}
                  onClick={() => onSelectPalette(t.id)}
                >
                  <span class="theme-quick-tile-name">{uiText(t.label)}</span>
                  <span class="theme-quick-tile-right">
                    <span class="theme-quick-tile-scheme">{uiText(variant === "dark" ? "深色" : "浅色")}</span>
                    {isSelected ? <CheckIcon size={12} /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {active.themeDef.fxOptions?.length ? (
          <div class="theme-quick-section theme-quick-fx-section">
            <div class="theme-quick-label">
              <span>{uiText("特效子开关")}</span>
            </div>
            <div class="theme-quick-fx-row">
              {active.themeDef.fxOptions.map((opt) => {
                const on = active.fx[opt.key];
                return (
                  <button
                    key={opt.key}
                    type="button"
                    class={`theme-quick-fx-chip${on ? " is-on" : ""}`}
                    aria-pressed={on}
                    onClick={() => onTogglePrismOption(opt.key, !on)}
                  >
                    {uiText(opt.shortLabel)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </FloatingPopover>
    </div>
  );
}
