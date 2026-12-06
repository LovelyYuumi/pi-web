export type ColorSchemePref = "system" | "light" | "dark";
export const PALETTES = [
  { id: "jade", label: "青瓷" },
  { id: "blueprint", label: "蓝晒" },
  { id: "amber", label: "琥珀" },
  { id: "iris", label: "鸢尾" }
] as const;
export type PaletteId = (typeof PALETTES)[number]["id"];
export type UiFontId =
  | "system"
  | "humanist"
  | "rounded"
  | "editorial-serif"
  | "classic-serif"
  | "monospace-ui";
export type MonoFontId =
  | "system-mono"
  | "jetbrains"
  | "fira"
  | "menlo"
  | "pt-mono"
  | "monaco";
export type FontSizeId = "compact" | "default" | "comfortable";

export interface AppearancePrefs {
  theme: ColorSchemePref;
  palette: PaletteId;
  uiFont: UiFontId;
  monoFont: MonoFontId;
  fontSize: FontSizeId;
}

export const THEME_STORAGE_KEY = "pi-web-color-scheme";
export const PALETTE_STORAGE_KEY = "pi-web-palette";
export const UI_FONT_STORAGE_KEY = "pi-web-ui-font";
export const MONO_FONT_STORAGE_KEY = "pi-web-mono-font";
export const FONT_SIZE_STORAGE_KEY = "pi-web-font-size";

export const APPEARANCE_STORAGE_KEYS = [
  THEME_STORAGE_KEY,
  PALETTE_STORAGE_KEY,
  UI_FONT_STORAGE_KEY,
  MONO_FONT_STORAGE_KEY,
  FONT_SIZE_STORAGE_KEY
] as const;

export const DEFAULT_APPEARANCE: AppearancePrefs = {
  theme: "system",
  palette: "jade",
  uiFont: "system",
  monoFont: "system-mono",
  fontSize: "default"
};

export interface FontPreset<T extends string> {
  id: T;
  label: string;
  subtitle: string;
  sample: string;
  cssStack: string;
}

export const UI_FONT_PRESETS: FontPreset<UiFontId>[] = [
  {
    id: "system",
    label: "现代默认",
    subtitle: "Inter 搭配苹方清晰无衬线",
    sample: "静谧编辑室 · Quiet Workbench",
    cssStack:
      '"Inter Variable", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "HarmonyOS Sans SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif'
  },
  {
    id: "humanist",
    label: "人文无衬线",
    subtitle: "Avenir Next / 雅致几何",
    sample: "优雅而克制的阅读体验 · 0123",
    cssStack:
      '"Avenir Next", "Avenir", "Optima", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif'
  },
  {
    id: "rounded",
    label: "圆体亲和",
    subtitle: "SF Rounded / 柔和圆角笔触",
    sample: "轻量对话 · Friendly Tone",
    cssStack:
      'ui-rounded, "SF Pro Rounded", "Hiragino Maru Gothic ProN", "Arial Rounded MT Bold", "YouYuan", "PingFang SC", sans-serif'
  },
  {
    id: "editorial-serif",
    label: "编辑室衬线",
    subtitle: "New York / Charter / 宋体",
    sample: "深度思考与长文写作 · Editorial",
    cssStack:
      'ui-serif, "New York", "Charter", "Georgia", "Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", serif'
  },
  {
    id: "classic-serif",
    label: "典雅书卷",
    subtitle: "Iowan Old Style / 霞鹜/楷体",
    sample: "温润书卷感 · Classic Prose",
    cssStack:
      '"Iowan Old Style", "Palatino", "Baskerville", "LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "Songti SC", serif'
  },
  {
    id: "monospace-ui",
    label: "极客等宽",
    subtitle: "全局等宽代码风格（中英混排偏宽）",
    sample: "const pi = rpc('1.8.0');",
    cssStack: "var(--font-mono)"
  }
];

export const MONO_FONT_PRESETS: FontPreset<MonoFontId>[] = [
  {
    id: "system-mono",
    label: "JetBrains Mono",
    subtitle: "内置开发者等宽字体",
    sample: "fn run(cmd: &str) -> Result<()>",
    cssStack: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace'
  },
  {
    id: "jetbrains",
    label: "Maple / JetBrains",
    subtitle: "优先本机 Maple / JetBrains Mono",
    sample: "const diff = a !== b && c >= 0;",
    cssStack: '"Maple Mono", "JetBrains Mono", "JetBrains Mono Variable", "SF Mono", ui-monospace, Menlo, Consolas, monospace'
  },
  {
    id: "fira",
    label: "Fira Code",
    subtitle: "连字编程风格 · 需本机已装",
    sample: "const arrow = (x) => x ?? [];",
    cssStack: '"Fira Code", "Fira Mono", "SF Mono", Menlo, Consolas, monospace'
  },
  {
    id: "menlo",
    label: "Menlo 经典",
    subtitle: "macOS 终端经典等宽",
    sample: "git diff --stat origin/main",
    cssStack: 'Menlo, "DejaVu Sans Mono", "Liberation Mono", Consolas, monospace'
  },
  {
    id: "pt-mono",
    label: "PT Mono",
    subtitle: "高识别度技术字体",
    sample: "0O 1Il !={} [] () <> 4721",
    cssStack: '"PT Mono", "Andale Mono", "SF Mono", Menlo, Consolas, monospace'
  },
  {
    id: "monaco",
    label: "Monaco 紧凑",
    subtitle: "高信息密度代码审阅",
    sample: "SELECT id, cwd FROM sessions;",
    cssStack: 'Monaco, "Courier New", Courier, monospace'
  }
];

export interface FontSizePreset {
  id: FontSizeId;
  label: string;
  subtitle: string;
  uiFontSizeRem: string;
  uiLineHeight: string;
  codeFontSizeRem: string;
}

export const FONT_SIZE_PRESETS: FontSizePreset[] = [
  {
    id: "compact",
    label: "紧凑",
    subtitle: "0.875rem · 高密度信息",
    uiFontSizeRem: "0.875rem",
    uiLineHeight: "1.55",
    codeFontSizeRem: "0.75rem"
  },
  {
    id: "default",
    label: "标准",
    subtitle: "0.9375rem · 均衡阅读",
    uiFontSizeRem: "0.9375rem",
    uiLineHeight: "1.62",
    codeFontSizeRem: "0.8125rem"
  },
  {
    id: "comfortable",
    label: "舒展",
    subtitle: "1.03125rem · 宽松长文",
    uiFontSizeRem: "1.03125rem",
    uiLineHeight: "1.7",
    codeFontSizeRem: "0.875rem"
  }
];

const UI_FONT_SET = new Set<string>(UI_FONT_PRESETS.map((p) => p.id));
const MONO_FONT_SET = new Set<string>(MONO_FONT_PRESETS.map((p) => p.id));
const FONT_SIZE_SET = new Set<string>(FONT_SIZE_PRESETS.map((p) => p.id));

/**
 * Resolves the effective rendered color scheme given the user's preference and OS dark mode state.
 */
export function resolveColorScheme(pref: ColorSchemePref, osDark: boolean): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  return osDark ? "dark" : "light";
}

/**
 * Two-state quick toggle for space-constrained UI chrome:
 * Always flips to the opposite of the currently *rendered* scheme.
 * If the target matches the OS preference, reverts to "system" (clearing the override)
 * so we don't invisibly pin against future OS transitions.
 */
export function computeQuickThemeToggle(
  currentPref: ColorSchemePref,
  osDark: boolean
): ColorSchemePref {
  const rendered = resolveColorScheme(currentPref, osDark);
  const target: "light" | "dark" = rendered === "dark" ? "light" : "dark";
  const osTheme: "light" | "dark" = osDark ? "dark" : "light";
  return target === osTheme ? "system" : target;
}

/**
 * Reads appearance preferences from storage, validating each entry and falling back cleanly.
 */
export function readStoredAppearance(
  storage: Pick<Storage, "getItem"> | undefined = typeof localStorage !== "undefined"
    ? localStorage
    : undefined
): AppearancePrefs {
  if (!storage) return { ...DEFAULT_APPEARANCE };
  try {
    const rawTheme = storage.getItem(THEME_STORAGE_KEY);
    const rawPalette = storage.getItem(PALETTE_STORAGE_KEY);
    const palette = PALETTES.find((item) => item.id === rawPalette);
    const rawUiFont = storage.getItem(UI_FONT_STORAGE_KEY);
    const rawMonoFont = storage.getItem(MONO_FONT_STORAGE_KEY);
    const rawFontSize = storage.getItem(FONT_SIZE_STORAGE_KEY);

    return {
      theme: rawTheme === "light" || rawTheme === "dark" ? rawTheme : "system",
      palette: palette?.id ?? DEFAULT_APPEARANCE.palette,
      uiFont: rawUiFont && UI_FONT_SET.has(rawUiFont) ? (rawUiFont as UiFontId) : "system",
      monoFont:
        rawMonoFont && MONO_FONT_SET.has(rawMonoFont) ? (rawMonoFont as MonoFontId) : "system-mono",
      fontSize:
        rawFontSize && FONT_SIZE_SET.has(rawFontSize) ? (rawFontSize as FontSizeId) : "default"
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

/**
 * Persists appearance preferences, removing entries when set back to their default value.
 */
export function writeStoredAppearance(
  prefs: AppearancePrefs,
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined = typeof localStorage !== "undefined"
    ? localStorage
    : undefined
): void {
  if (!storage) return;
  try {
    if (prefs.palette === DEFAULT_APPEARANCE.palette) storage.removeItem(PALETTE_STORAGE_KEY);
    else storage.setItem(PALETTE_STORAGE_KEY, prefs.palette);
    if (prefs.theme === "system") {
      storage.removeItem(THEME_STORAGE_KEY);
    } else {
      storage.setItem(THEME_STORAGE_KEY, prefs.theme);
    }

    if (prefs.uiFont === "system") {
      storage.removeItem(UI_FONT_STORAGE_KEY);
    } else {
      storage.setItem(UI_FONT_STORAGE_KEY, prefs.uiFont);
    }

    if (prefs.monoFont === "system-mono") {
      storage.removeItem(MONO_FONT_STORAGE_KEY);
    } else {
      storage.setItem(MONO_FONT_STORAGE_KEY, prefs.monoFont);
    }

    if (prefs.fontSize === "default") {
      storage.removeItem(FONT_SIZE_STORAGE_KEY);
    } else {
      storage.setItem(FONT_SIZE_STORAGE_KEY, prefs.fontSize);
    }
  } catch {
    // Ignore storage quota or sandbox restriction
  }
}

/**
 * Applies theme and typography attributes onto document.documentElement and <meta name="color-scheme">.
 */
export function applyAppearanceToDocument(prefs: AppearancePrefs): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (prefs.palette === DEFAULT_APPEARANCE.palette) delete root.dataset.palette;
  else root.dataset.palette = prefs.palette;

  if (prefs.theme === "light" || prefs.theme === "dark") {
    root.dataset.theme = prefs.theme;
  } else {
    delete root.dataset.theme;
  }

  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute("content", prefs.theme === "system" ? "light dark" : prefs.theme);
  }

  if (prefs.uiFont && prefs.uiFont !== "system") {
    root.dataset.uiFont = prefs.uiFont;
  } else {
    delete root.dataset.uiFont;
  }

  if (prefs.monoFont && prefs.monoFont !== "system-mono") {
    root.dataset.monoFont = prefs.monoFont;
  } else {
    delete root.dataset.monoFont;
  }

  if (prefs.fontSize && prefs.fontSize !== "default") {
    root.dataset.fontSize = prefs.fontSize;
    root.dataset.density = prefs.fontSize;
  } else {
    delete root.dataset.fontSize;
    delete root.dataset.density;
  }
}
