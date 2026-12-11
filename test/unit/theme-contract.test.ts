import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BRAND_ICON_PALETTES,
  buildBrandIconSvg,
  buildFaviconDataUri
} from "../../web/src/lib/brand-icon.js";
import {
  DEFAULT_APPEARANCE,
  THEME_REGISTRY,
  contrastRatio,
  getThemeDefinition,
  resolveActiveTheme,
  resolveAppearanceStyle,
  selectColorSchemePrefs,
  selectPalettePrefs,
  supportsColorScheme,
  toggleQuickThemePrefs,
  toggleThemeFxOptionPrefs
} from "../../web/src/lib/appearance.js";

const ROOT = resolve(import.meta.dirname, "../..");
const TOKENS_CSS = readFileSync(resolve(ROOT, "web/src/styles/tokens.css"), "utf8");
const THEME_INIT_JS = readFileSync(resolve(ROOT, "web/public/theme-init.js"), "utf8");

const REQUIRED_LAYER1_TOKENS = [
  "--canvas",
  "--rail",
  "--surface",
  "--elevated",
  "--line",
  "--line-strong",
  "--ink",
  "--ink-2",
  "--ink-3",
  "--accent",
  "--accent-hover",
  "--accent-ink",
  "--accent-soft",
  "--accent-line",
  "--success"
] as const;

const REQUIRED_LAYER2_SURFACE_TOKENS = [
  "--ambient-bg",
  "--surface-chrome",
  "--surface-header",
  "--surface-chrome-blur",
  "--surface-popover",
  "--surface-popover-blur",
  "--surface-popover-border",
  "--surface-popover-shadow",
  "--brand-mark-bg",
  "--brand-mark-ink",
  "--brand-mark-shadow",
  "--brand-bg-from",
  "--brand-bg-to",
  "--brand-facet-light",
  "--brand-facet-mid",
  "--brand-facet-dark",
  "--brand-spark",
  "--brand-glint",
  "--prose-body",
  "--prose-heading",
  "--prose-strong",
  "--prose-code-ink",
  "--prose-code-bg",
  "--prose-code-border",
  "--meter-fill",
  "--status-ok-glow",
  "--composer-bg",
  "--composer-blur",
  "--composer-border",
  "--composer-focus-border",
  "--composer-shadow",
  "--composer-focus-shadow",
  "--send-btn-bg",
  "--send-btn-ink",
  "--send-btn-shadow",
  "--hero-pill-bg",
  "--hero-pill-border",
  "--hero-pill-ink",
  "--hero-pill-shadow",
  "--active-row-bg",
  "--active-row-border",
  "--active-row-shadow",
  "--user-bubble-bg",
  "--user-bubble-border",
  "--user-bubble-shadow",
  "--composer-pill-bg",
  "--composer-pill-border"
] as const;

function extractCssBlockBody(css: string, selectorMarker: string): string {
  const normalizedCss = css.replace(/\r\n/g, "\n");
  const normalizedMarker = selectorMarker.replace(/\r\n/g, "\n");
  const idx = normalizedCss.indexOf(normalizedMarker);
  if (idx < 0) return "";
  const openBrace = normalizedCss.indexOf("{", idx);
  if (openBrace < 0) return "";
  let depth = 0;
  for (let i = openBrace; i < normalizedCss.length; i++) {
    if (normalizedCss[i] === "{") depth++;
    else if (normalizedCss[i] === "}") {
      depth--;
      if (depth === 0) return normalizedCss.slice(openBrace + 1, i);
    }
  }
  return "";
}

describe("theme architecture contract guards", () => {
  it("declares every Layer-1 and Layer-2 semantic token on default :root", () => {
    const rootBlock = extractCssBlockBody(TOKENS_CSS, ":root {");
    expect(rootBlock.length).toBeGreaterThan(0);
    for (const token of [...REQUIRED_LAYER1_TOKENS, ...REQUIRED_LAYER2_SURFACE_TOKENS]) {
      expect(rootBlock, `tokens.css :root missing default token ${token}`).toContain(`${token}:`);
    }
  });

  it("keeps every THEME_REGISTRY palette synchronized across tokens.css and theme-init.js", () => {
    const initPalettesMatch = THEME_INIT_JS.match(/var palettes\s*=\s*\[([^\]]+)\]/);
    expect(initPalettesMatch, "theme-init.js must declare var palettes = [...]").not.toBeNull();
    const initPalettes = initPalettesMatch![1]!;

    for (const theme of THEME_REGISTRY) {
      expect(initPalettes, `theme-init.js palettes array missing "${theme.id}"`).toContain(`"${theme.id}"`);
      if (theme.id === "jade") continue;

      expect(
        TOKENS_CSS,
        `tokens.css missing [data-palette="${theme.id}"] selector`
      ).toContain(`[data-palette="${theme.id}"]`);
      expect(
        TOKENS_CSS,
        `tokens.css missing [data-swatch="${theme.id}"] selector`
      ).toContain(`[data-swatch="${theme.id}"]`);

      if (theme.tier === "special") {
        const block = extractCssBlockBody(TOKENS_CSS, `:root[data-palette="${theme.id}"]`);
        expect(block.length, `special theme "${theme.id}" must have a dedicated :root[data-palette] block`).toBeGreaterThan(0);
        for (const token of [...REQUIRED_LAYER1_TOKENS, ...REQUIRED_LAYER2_SURFACE_TOKENS]) {
          expect(
            block,
            `special theme "${theme.id}" in tokens.css must override ${token} to prevent default-theme leakage`
          ).toContain(`${token}:`);
        }
      }
    }
  });

  it("forbids hardcoded Jade palette colors in core component stylesheets", () => {
    const coreFiles = [
      "web/src/styles/shell.css",
      "web/src/styles/ui.css",
      "web/src/styles/config.css",
      "web/src/styles/conversation.css",
      "web/src/styles/app.css"
    ];
    const forbiddenPattern = /#0f6e64|#4cc3b4|#70d3c4|rgba\(\s*15\s*,\s*110\s*,\s*100|rgba\(\s*76\s*,\s*195\s*,\s*180/i;
    for (const rel of coreFiles) {
      const css = readFileSync(resolve(ROOT, rel), "utf8");
      expect(forbiddenPattern.test(css), `${rel} contains hardcoded Jade color — use semantic CSS tokens instead`).toBe(false);
    }
  });

  it("handles declarative palette & color-scheme state transitions consistently", () => {
    expect(getThemeDefinition("prism").darkOnly).toBe(true);
    expect(supportsColorScheme("prism", "light")).toBe(false);
    expect(supportsColorScheme("prism", "dark")).toBe(true);
    expect(supportsColorScheme("blueprint", "light")).toBe(true);

    // Selecting a special dark-only theme remembers the prior standard palette
    const onBlueprint = selectPalettePrefs(DEFAULT_APPEARANCE, "light", "blueprint");
    expect(onBlueprint.palette).toBe("blueprint");
    const onPrism = selectPalettePrefs(onBlueprint, "light", "prism");
    expect(onPrism.palette).toBe("prism");
    expect(onPrism.details?.lastStandardPalette).toBe("blueprint");
    expect(resolveActiveTheme(onPrism, "light").effectiveScheme).toBe("dark");
    expect(resolveActiveTheme(onPrism, "light").capabilities.backdrop).toBe(true);

    // Choosing Light while on a dark-only theme restores lastLightPalette; switching to Sakura and back to Dark restores Prism!
    const backToLight = selectColorSchemePrefs(onPrism, "light", false);
    expect(backToLight.theme).toBe("light");
    expect(backToLight.palette).toBe("blueprint");

    // Smart light/dark pairing preserves remembered dark optical theme across standard light selection:
    // Forge (dark) -> Light -> Blueprint (light) -> Dark restores Forge!
    const onForge = selectPalettePrefs(DEFAULT_APPEARANCE, "light", "forge");
    const forgeLight = selectColorSchemePrefs(onForge, "light", false);
    const lightBlueprint = selectPalettePrefs(forgeLight, "light", "blueprint");
    expect(lightBlueprint.palette).toBe("blueprint");
    expect(lightBlueprint.details?.lastDarkPalette).toBe("forge");
    const backToForge = selectColorSchemePrefs(lightBlueprint, "dark", true);
    expect(backToForge.theme).toBe("dark");
    expect(backToForge.palette).toBe("forge");

    // Smart light/dark pairing between light-only Sakura Glass and dark-only Obsidian Prism
    const onSakura = selectPalettePrefs(onPrism, "dark", "sakura");
    expect(onSakura.palette).toBe("sakura");
    expect(onSakura.theme).toBe("light");
    expect(resolveActiveTheme(onSakura, "dark").effectiveScheme).toBe("light");
    expect(onSakura.details?.lastDarkPalette).toBe("prism");
    const backToDark = selectColorSchemePrefs(onSakura, "dark", true);
    expect(backToDark.theme).toBe("dark");
    expect(backToDark.palette).toBe("prism");
    const backToSakura = toggleQuickThemePrefs(backToDark, true);
    expect(backToSakura.theme).toBe("light");
    expect(backToSakura.palette).toBe("sakura");

    // Choosing System while OS is Light also exits dark-only theme cleanly
    const backToSystemLight = selectColorSchemePrefs(onPrism, "system", false);
    expect(backToSystemLight.theme).toBe("system");
    expect(backToSystemLight.palette).toBe("blueprint");

    // Choosing Dark or System(when OS is Dark) stays on the dark-only theme
    const stayDark = selectColorSchemePrefs(onPrism, "dark", false);
    expect(stayDark.theme).toBe("dark");
    expect(stayDark.palette).toBe("prism");
    const staySystemDark = selectColorSchemePrefs(onPrism, "system", true);
    expect(staySystemDark.theme).toBe("system");
    expect(staySystemDark.palette).toBe("prism");

    // Quick theme toggle (Opt+Cmd+T) exits dark-only theme to Light + remembered light palette
    const toggled = toggleQuickThemePrefs(onPrism, true);
    expect(toggled.theme).toBe("light");
    expect(toggled.palette).toBe("blueprint");

    // FX sub-option helper toggles cleanly without mutating unrelated fields
    const withSnow = toggleThemeFxOptionPrefs(onPrism, "prismSnow", true);
    expect(resolveActiveTheme(withSnow, "dark").fx.prismSnow).toBe(true);
    expect(resolveActiveTheme(withSnow, "dark").fx.prismMatrix).toBe(true);
  });

  it("renders every chrome/composer/workbench popover through Top-Layer FloatingPopover to prevent backdrop-filter occlusion", () => {
    const popoverHosts = [
      "web/src/components/QuotaPopover.tsx",
      "web/src/components/HeaderBar.tsx",
      "web/src/components/ThemeQuickPopover.tsx",
      "web/src/components/Composer.tsx",
      "web/src/components/Dropdown.tsx",
      "web/src/components/ContextMeter.tsx",
      "web/src/components/prism/PrismComposerHud.tsx",
      "web/src/components/git/GitControlBar.tsx"
    ];
    for (const rel of popoverHosts) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} must render floating overlays via FloatingPopover`).toContain("<FloatingPopover");
    }
  });

  it("provides a theme-matched Faceted Studio Prism icon & favicon data URI for every THEME_REGISTRY palette", () => {
    for (const theme of THEME_REGISTRY) {
      const iconPalette = BRAND_ICON_PALETTES[theme.id];
      expect(iconPalette, `BRAND_ICON_PALETTES missing "${theme.id}"`).toBeDefined();
      const svg = buildBrandIconSvg(theme.id);
      expect(svg).toContain("<svg");
      expect(svg).toContain(iconPalette.bgFrom);
      expect(svg).toContain(iconPalette.facetLight);
      const uri = buildFaviconDataUri(theme.id);
      expect(uri.startsWith("data:image/svg+xml,")).toBe(true);
      expect(THEME_INIT_JS, `theme-init.js iconPalettes missing "${theme.id}"`).toContain(`${theme.id}: ["${iconPalette.bgFrom}"`);
    }
  });

  it("preserves separate light/dark palette slots and custom colors on repeat click", () => {
    const separate = {
      ...DEFAULT_APPEARANCE,
      theme: "dark" as const,
      details: {
        separate: true,
        variants: {
          light: { palette: "jade" as const, colors: { accent: "#0f6e64" } },
          dark: { palette: "blueprint" as const, colors: { accent: "#3366cc" } }
        }
      }
    };

    // Entering dark-only Prism from dark, then clicking Light, MUST preserve Light's saved jade slot!
    const darkPrism = selectPalettePrefs(separate, "dark", "prism");
    expect(resolveAppearanceStyle(darkPrism, "dark").palette).toBe("prism");
    expect(resolveAppearanceStyle(darkPrism, "light").palette).toBe("jade");
    const backLight = selectColorSchemePrefs(darkPrism, "light", true);
    expect(backLight.theme).toBe("light");
    expect(resolveAppearanceStyle(backLight, "light").palette).toBe("jade");

    // Selecting dark-only Forge while currently in Light slot MUST write Forge to dark slot & keep Light's jade intact!
    const lightToForge = selectPalettePrefs(backLight, "light", "forge");
    expect(lightToForge.theme).toBe("dark");
    expect(resolveAppearanceStyle(lightToForge, "light").palette).toBe("jade");
    expect(resolveAppearanceStyle(lightToForge, "dark").palette).toBe("forge");

    // Re-clicking the already active palette preserves its custom colors instead of wiping them
    const repeatClick = selectPalettePrefs(backLight, "light", "jade");
    expect(resolveAppearanceStyle(repeatClick, "light").colors).toEqual({ accent: "#0f6e64" });
  });

  it("maintains WCAG AA >= 4.5:1 contrast for ALL special optical themes against canvas and protects modal dialog popovers", () => {
    for (const theme of THEME_REGISTRY.filter((t) => t.tier === "special")) {
      const block = extractCssBlockBody(TOKENS_CSS, `:root[data-palette="${theme.id}"]`);
      expect(block.length, `Missing token block for special theme "${theme.id}"`).toBeGreaterThan(0);
      const readHex = (token: string) => {
        const m = block.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})`));
        expect(m, `Missing hex token ${token} in ${theme.id} block`).not.toBeNull();
        return m![1]!;
      };
      const canvas = readHex("--canvas");
      for (const token of ["--ink", "--ink-2", "--ink-3", "--prose-body", "--prose-heading", "--prose-strong"]) {
        const fg = readHex(token);
        expect(
          contrastRatio(fg, canvas),
          `Special theme "${theme.id}" ${token} (${fg}) vs ${canvas} must meet WCAG AA >= 4.5:1`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    const floatingSrc = readFileSync(resolve(ROOT, "web/src/components/FloatingPopover.tsx"), "utf8");
    expect(floatingSrc).toContain('closest("dialog") ?? document.body');
  });

  it("uses canonical data-visual-mode/data-palette selectors across app and User Guide stylesheets for every special theme", () => {
    const stylesheets = [
      "web/src/styles/app.css",
      "web/src/styles/guide.css",
      "web/src/styles/obsidian-prism.css",
      "web/src/styles/tokens.css"
    ];
    for (const rel of stylesheets) {
      const css = readFileSync(resolve(ROOT, rel), "utf8");
      expect(css, `${rel} must not use non-existent data-theme-fx selector`).not.toContain("data-theme-fx");
    }

    const guideCss = readFileSync(resolve(ROOT, "web/src/styles/guide.css"), "utf8");
    for (const theme of THEME_REGISTRY.filter((t) => t.tier === "special")) {
      const guideBlock = extractCssBlockBody(guideCss, `:root[data-palette="${theme.id}"]`);
      expect(guideBlock.length, `guide.css must define a token block for special theme "${theme.id}"`).toBeGreaterThan(0);
      for (const token of ["--gd-bg", "--gd-surface", "--gd-accent", "--gd-stage-bg", "--gd-stage-accent"]) {
        expect(guideBlock, `guide.css "${theme.id}" block missing ${token}`).toContain(`${token}:`);
      }
      expect(guideCss).toContain(`:root[data-visual-mode="${theme.id}"] .gd-progress-beam`);
      expect(guideCss).toContain(`:root[data-visual-mode="${theme.id}"] .gd-btn-primary`);
    }

    // ThemeQuickPopover FX chips must use semantic accent tokens (never hardcoded pale purple text unreadable on light themes)
    const palettesCss = readFileSync(resolve(ROOT, "web/src/styles/palettes.css"), "utf8");
    const fxChipOn = extractCssBlockBody(palettesCss, ".theme-quick-fx-chip.is-on");
    expect(fxChipOn).toContain("color: var(--accent)");
    expect(fxChipOn).toContain("background: var(--accent-soft)");
    expect(palettesCss).toContain('.palette-special-choice[data-swatch="sakura"] .palette-fx-tag');

    // Light-mode Sakura Glass must explicitly override dark hover/active states in obsidian-prism.css
    const fxCss = readFileSync(resolve(ROOT, "web/src/styles/obsidian-prism.css"), "utf8");
    expect(fxCss).toContain('html[data-visual-mode="sakura"] .prism-hud-pill:hover');
    expect(fxCss).toContain('html[data-visual-mode="sakura"] .prism-dash-collapse-btn:hover');
    expect(fxCss).toContain('html[data-visual-mode="sakura"] .nebula-slider-box[data-tier="5"] .nebula-slider-step-btn.is-active');

    // White text on gradient stops of Prism/Sakura guide CTAs and Sakura high-tier slider badges must meet WCAG AA >= 4.5:1
    for (const [label, css, selector] of [
      ["prism CTA", guideCss, ':root[data-visual-mode="prism"] .gd-btn-primary'],
      ["prism CTA hover", guideCss, ':root[data-visual-mode="prism"] .gd-btn-primary:hover'],
      ["sakura CTA", guideCss, ':root[data-visual-mode="sakura"] .gd-btn-primary'],
      ["sakura CTA hover", guideCss, ':root[data-visual-mode="sakura"] .gd-btn-primary:hover'],
      ["sakura tier 4/5 badge", fxCss, 'html[data-visual-mode="sakura"] .nebula-slider-badge[data-tier="4"],\nhtml[data-visual-mode="sakura"] .nebula-slider-badge[data-tier="5"]']
    ] as const) {
      const body = extractCssBlockBody(css, selector);
      const bgLine = body.match(/background:\s*linear-gradient\(([^)]+)\)/);
      expect(bgLine, `Missing gradient in ${label}`).not.toBeNull();
      const stops = [...bgLine![1]!.matchAll(/#[0-9a-fA-F]{6}/g)].map((m) => m[0]!);
      expect(stops.length, `Expected hex stops in ${label}`).toBeGreaterThanOrEqual(2);
      for (const stop of stops) {
        expect(
          contrastRatio("#ffffff", stop),
          `White text on ${label} gradient stop ${stop} must meet WCAG AA >= 4.5:1`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Verify CRLF checkouts (e.g. Windows runners) still match multi-line selectors reliably
    const crlfFxCss = fxCss.replace(/\r?\n/g, "\r\n");
    expect(
      extractCssBlockBody(
        crlfFxCss,
        'html[data-visual-mode="sakura"] .nebula-slider-badge[data-tier="4"],\nhtml[data-visual-mode="sakura"] .nebula-slider-badge[data-tier="5"]'
      )
    ).toContain("linear-gradient(");

    // theme-init.js normalizes retired separate-slot palettes ("amber"/"iris") before falling back to global palette
    expect(THEME_INIT_JS).toContain('if (raw === "amber" || raw === "iris") return "jade";');
  });
});
