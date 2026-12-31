import { syncThemeFavicon } from "./brand-icon";
import { syncDesktopThemeIcon } from "./desktop-bridge";

export type ColorSchemePref = "system" | "macos" | "light" | "dark";
export type ThemeTier = "standard" | "special";
export type ThemeFxOptionKey = "prismMatrix" | "prismSnow" | "prismDashboard";

export interface ThemeFxOptionDef {
  readonly key: ThemeFxOptionKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly defaultEnabled: boolean;
}

export interface ThemeCapabilities {
  readonly customColors: boolean;
  readonly backdrop: boolean;
  readonly nebulaSlider: boolean;
  readonly composerHud: boolean;
  readonly emptyDashboard: boolean;
}

export type SpecialVisualMode = "prism" | "forge" | "aurora" | "astral" | "eclipse" | "abyss" | "sakura" | "xuan" | "fizz" | "honey";

export interface ThemeDefinition<Id extends string = string> {
  readonly id: Id;
  readonly label: string;
  readonly tier: ThemeTier;
  readonly schemes: readonly ("light" | "dark")[];
  readonly darkOnly: boolean;
  readonly lightOnly?: boolean;
  readonly swatches: { readonly light?: string; readonly dark?: string };
  readonly visualMode?: SpecialVisualMode;
  readonly badge?: string;
  readonly shortBadge?: string;
  readonly description?: string;
  readonly darkOnlyHint?: string;
  readonly schemeOnlyHint?: string;
  readonly dashboardTitle?: string;
  readonly particleToggleLabels?: { readonly show: string; readonly hide: string };
  readonly fxOptions?: readonly ThemeFxOptionDef[];
  readonly capabilities: ThemeCapabilities;
}

const STANDARD_CAPABILITIES: ThemeCapabilities = {
  customColors: true,
  backdrop: false,
  nebulaSlider: false,
  composerHud: false,
  emptyDashboard: false
};

const SPECIAL_CAPABILITIES: ThemeCapabilities = {
  customColors: false,
  backdrop: true,
  nebulaSlider: true,
  composerHud: true,
  emptyDashboard: true
};

export const THEME_REGISTRY = [
  {
    id: "jade",
    label: "青瓷",
    tier: "standard",
    schemes: ["light", "dark"],
    darkOnly: false,
    swatches: { light: "#0F6E64", dark: "#4CC3B4" },
    capabilities: STANDARD_CAPABILITIES
  },
  {
    id: "blueprint",
    label: "蓝晒",
    tier: "standard",
    schemes: ["light", "dark"],
    darkOnly: false,
    swatches: { light: "#2856A0", dark: "#7FB0FF" },
    capabilities: STANDARD_CAPABILITIES
  },
  {
    id: "prism",
    label: "黑曜棱镜",
    tier: "special",
    schemes: ["dark"],
    darkOnly: true,
    swatches: { dark: "#A78BFA" },
    visualMode: "prism",
    badge: "特效 · 深色",
    shortBadge: "特效",
    description: "深空光学玻璃质感、六档星云能量推理滑块、追光字符矩阵、底栏 HUD 与空态热力卡。",
    darkOnlyHint: "黑曜棱镜为深色专属光学主题，切换「浅色」将自动切回上次使用的浅色主题。",
    schemeOnlyHint: "黑曜棱镜仅支持深色",
    dashboardTitle: "黑曜用量概览",
    particleToggleLabels: { show: "开启飘雪", hide: "隐藏飘雪" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "追光字符矩阵",
        shortLabel: "字符矩阵",
        description: "暗黑代码流光随鼠标点亮",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "飘雪粒子彩蛋",
        shortLabel: "飘雪彩蛋",
        description: "柔光星雪粒子轻盈飘落",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  },
  {
    id: "forge",
    label: "熔金锻炉",
    tier: "special",
    schemes: ["dark"],
    darkOnly: true,
    swatches: { dark: "#F5B942" },
    visualMode: "forge",
    badge: "特效 · 深色",
    shortBadge: "特效",
    description: "深曜黑金锻造质感、熔金炽焰推理滑块、炉火微晕网格、缓升星火粒子与空态热力卡。",
    darkOnlyHint: "熔金锻炉为深色专属光学主题，切换「浅色」将自动切回上次使用的浅色主题。",
    schemeOnlyHint: "熔金锻炉仅支持深色",
    dashboardTitle: "熔金用量概览",
    particleToggleLabels: { show: "开启星火", hide: "隐藏星火" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "炉火微晕网格",
        shortLabel: "炉火微晕",
        description: "暖金金属星阵随光标泛起热晕",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "星火粒子彩蛋",
        shortLabel: "星火彩蛋",
        description: "温润金色余烬星火轻盈缓升",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  },
  {
    id: "aurora",
    label: "极光冰川",
    tier: "special",
    schemes: ["dark"],
    darkOnly: true,
    swatches: { dark: "#34D399" },
    visualMode: "aurora",
    badge: "特效 · 深色",
    shortBadge: "特效",
    description: "极夜峡湾冰川玻璃质感、极光折射推理滑块、动态极光纱幕、冰晶微尘与空态热力卡。",
    darkOnlyHint: "极光冰川为深色专属光学主题，切换「浅色」将自动切回上次使用的浅色主题。",
    schemeOnlyHint: "极光冰川仅支持深色",
    dashboardTitle: "极光用量概览",
    particleToggleLabels: { show: "开启冰晶", hide: "隐藏冰晶" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "极光动态纱幕",
        shortLabel: "极光纱幕",
        description: "翡翠与冰蓝极光绸带轻缓流转",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "冰晶微尘彩蛋",
        shortLabel: "冰晶彩蛋",
        description: "极夜冰晶微光粒子轻缓漂浮",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  },
  {
    id: "astral",
    label: "星穹夜幕",
    tier: "special",
    schemes: ["dark"],
    darkOnly: true,
    swatches: { dark: "#8EA8FF" },
    visualMode: "astral",
    badge: "特效 · 深色",
    shortBadge: "特效",
    description: "深靛星空玻璃质感、星辉银河推理滑块、星座连线星图、流星微尘与空态热力卡。",
    darkOnlyHint: "星穹夜幕为深色专属光学主题，切换「浅色」将自动切回上次使用的浅色主题。",
    schemeOnlyHint: "星穹夜幕仅支持深色",
    dashboardTitle: "星穹用量概览",
    particleToggleLabels: { show: "开启流星", hide: "隐藏流星" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "星座连线",
        shortLabel: "星座连线",
        description: "光标牵引星点连成流动星座",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "流星微尘彩蛋",
        shortLabel: "流星彩蛋",
        description: "偶有流星划过的星尘微粒",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  },
  {
    id: "eclipse",
    label: "绯夜月蚀",
    tier: "special",
    schemes: ["dark"],
    darkOnly: true,
    swatches: { dark: "#F0567A" },
    visualMode: "eclipse",
    badge: "特效 · 深色",
    shortBadge: "特效",
    description: "酒红曜石玻璃质感、绯红月蚀推理滑块、月蚀光环、赤色流萤与空态热力卡。",
    darkOnlyHint: "绯夜月蚀为深色专属光学主题，切换「浅色」将自动切回上次使用的浅色主题。",
    schemeOnlyHint: "绯夜月蚀仅支持深色",
    dashboardTitle: "绯月用量概览",
    particleToggleLabels: { show: "开启流萤", hide: "隐藏流萤" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "月蚀光环",
        shortLabel: "月蚀光环",
        description: "绯红月环在内容后方缓缓呼吸",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "赤色流萤彩蛋",
        shortLabel: "流萤彩蛋",
        description: "赤色流萤光点缓慢漂浮",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  },
  {
    id: "abyss",
    label: "渊海萤光",
    tier: "special",
    schemes: ["dark"],
    darkOnly: true,
    swatches: { dark: "#5BD8F0" },
    visualMode: "abyss",
    badge: "特效 · 深色",
    shortBadge: "特效",
    description: "深海墨蓝玻璃质感、荧光水波推理滑块、深海水波焦散、浮游荧光与空态热力卡。",
    darkOnlyHint: "渊海萤光为深色专属光学主题，切换「浅色」将自动切回上次使用的浅色主题。",
    schemeOnlyHint: "渊海萤光仅支持深色",
    dashboardTitle: "渊海用量概览",
    particleToggleLabels: { show: "开启浮游", hide: "隐藏浮游" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "深海水波焦散",
        shortLabel: "水波焦散",
        description: "水底光纹随光标泛起荧光涟漪",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "浮游荧光彩蛋",
        shortLabel: "浮游彩蛋",
        description: "发光浮游生物微粒缓缓漂浮",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  },
  {
    id: "sakura",
    label: "樱雾琉璃",
    tier: "special",
    schemes: ["light"],
    darkOnly: false,
    lightOnly: true,
    swatches: { light: "#DB4C83" },
    visualMode: "sakura",
    badge: "特效 · 浅色",
    shortBadge: "特效",
    description: "晨雾瓷白虹彩琉璃质感、珠光棱镜推理滑块、日光折射光斑、飘落樱瓣与空态热力卡。",
    darkOnlyHint: "樱雾琉璃为浅色专属光学主题，切换「深色」将自动切回上次使用的深色主题。",
    schemeOnlyHint: "樱雾琉璃仅支持浅色",
    dashboardTitle: "樱雾用量概览",
    particleToggleLabels: { show: "开启樱瓣", hide: "隐藏樱瓣" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "日光折射光斑",
        shortLabel: "日光光斑",
        description: "晨雾琉璃柔光随光标轻轻折射",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "樱花飘落彩蛋",
        shortLabel: "樱瓣彩蛋",
        description: "半透明粉樱花瓣轻盈旋落",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  },
  {
    id: "xuan",
    label: "松烟宣纸",
    tier: "special",
    schemes: ["light"],
    darkOnly: false,
    lightOnly: true,
    swatches: { light: "#B42318" },
    visualMode: "xuan",
    badge: "特效 · 浅色",
    shortBadge: "特效",
    description: "宣纸暖白与松烟墨香质感、朱砂印泥推理滑块、水墨晕染、洒金纸屑与空态热力卡。",
    darkOnlyHint: "松烟宣纸为浅色专属光学主题，切换「深色」将自动切回上次使用的深色主题。",
    schemeOnlyHint: "松烟宣纸仅支持浅色",
    dashboardTitle: "宣纸用量概览",
    particleToggleLabels: { show: "开启洒金", hide: "隐藏洒金" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "水墨晕染",
        shortLabel: "水墨晕染",
        description: "淡墨与朱砂随光标在宣纸上缓缓晕开",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "洒金纸屑彩蛋",
        shortLabel: "洒金彩蛋",
        description: "松烟墨点与金箔碎屑轻盈漂浮",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  },
  {
    id: "fizz",
    label: "青柠气泡",
    tier: "special",
    schemes: ["light"],
    darkOnly: false,
    lightOnly: true,
    swatches: { light: "#2C7A3F" },
    visualMode: "fizz",
    badge: "特效 · 浅色",
    shortBadge: "特效",
    description: "薄荷奶白苏打玻璃质感、青柠气泡推理滑块、水波焦散、上升气泡与空态热力卡。",
    darkOnlyHint: "青柠气泡为浅色专属光学主题，切换「深色」将自动切回上次使用的深色主题。",
    schemeOnlyHint: "青柠气泡仅支持浅色",
    dashboardTitle: "青柠用量概览",
    particleToggleLabels: { show: "开启气泡", hide: "隐藏气泡" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "水波焦散",
        shortLabel: "水波焦散",
        description: "浅绿水波光网随光标泛起涟漪",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "上升气泡彩蛋",
        shortLabel: "气泡彩蛋",
        description: "半透明气泡带高光缓缓上浮",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  },
  {
    id: "honey",
    label: "蜜糖晨光",
    tier: "special",
    schemes: ["light"],
    darkOnly: false,
    lightOnly: true,
    swatches: { light: "#C2580C" },
    visualMode: "honey",
    badge: "特效 · 浅色",
    shortBadge: "特效",
    description: "奶油暖白晨光玻璃质感、蜜糖流光推理滑块、晨光散景、蜜色浮尘与空态热力卡。",
    darkOnlyHint: "蜜糖晨光为浅色专属光学主题，切换「深色」将自动切回上次使用的深色主题。",
    schemeOnlyHint: "蜜糖晨光仅支持浅色",
    dashboardTitle: "蜜糖用量概览",
    particleToggleLabels: { show: "开启浮尘", hide: "隐藏浮尘" },
    fxOptions: [
      {
        key: "prismMatrix",
        label: "晨光散景",
        shortLabel: "晨光散景",
        description: "暖金散景光斑随光标轻轻漂移",
        defaultEnabled: true
      },
      {
        key: "prismSnow",
        label: "蜜色浮尘彩蛋",
        shortLabel: "浮尘彩蛋",
        description: "金色花粉微尘缓慢漂浮",
        defaultEnabled: false
      },
      {
        key: "prismDashboard",
        label: "空态用量热力卡",
        shortLabel: "热力概览",
        description: "新会话展示本机 30 天热力格",
        defaultEnabled: true
      }
    ],
    capabilities: SPECIAL_CAPABILITIES
  }
] as const satisfies readonly ThemeDefinition[];

export type PaletteId = (typeof THEME_REGISTRY)[number]["id"];
export type StandardPaletteId = Extract<(typeof THEME_REGISTRY)[number], { tier: "standard" }>["id"];
export const PALETTES: readonly ThemeDefinition<PaletteId>[] = THEME_REGISTRY;

const THEME_BY_ID = new Map<PaletteId, ThemeDefinition<PaletteId>>(
  PALETTES.map((entry) => [entry.id, entry])
);

export function getThemeDefinition(palette?: PaletteId): ThemeDefinition<PaletteId> {
  return (palette && THEME_BY_ID.get(palette)) || THEME_BY_ID.get("jade")!;
}

export function supportsColorScheme(palette: PaletteId, scheme: "light" | "dark"): boolean {
  return getThemeDefinition(palette).schemes.includes(scheme);
}

export function isDarkOnlyPalette(palette?: PaletteId): boolean {
  return getThemeDefinition(palette).darkOnly;
}

export function isLightOnlyPalette(palette?: PaletteId): boolean {
  return Boolean(getThemeDefinition(palette).lightOnly);
}

export function isSingleSchemePalette(palette?: PaletteId): boolean {
  return getThemeDefinition(palette).schemes.length === 1;
}

export function isStandardPalette(palette?: PaletteId): palette is StandardPaletteId {
  return getThemeDefinition(palette).tier === "standard";
}
export type UiFontId =
  | "system"
  | "inter"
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
export type ReadingWidth = "standard" | "wide" | "full";
export type PreviewWidth = "fit" | "reading";
export type ThemeColors = Partial<Record<"background" | "foreground" | "accent", string>>;

export interface AppearanceStyle {
  palette?: PaletteId;
  colors?: ThemeColors;
  uiFont?: UiFontId;
  bodyFont?: UiFontId | "inherit";
  monoFont?: MonoFontId;
}

export interface AppearanceDetails {
  colors?: ThemeColors;
  bodyFont?: UiFontId | "inherit";
  variants?: { light: AppearanceStyle; dark: AppearanceStyle };
  separate?: boolean;
  density?: FontSizeId;
  uiSize?: number;
  proseSize?: number;
  codeSize?: number;
  terminalSize?: number;
  proseLineHeight?: number;
  width?: ReadingWidth;
  previewWidth?: PreviewWidth;
  contrast?: "high";
  motion?: "reduce";
  diff?: "signs";
  sidebar?: "translucent";
  spellcheck?: boolean;
  smartPunctuation?: boolean;
  pointer?: boolean;
  terminalTheme?: "light" | "dark";
  uiWeight?: "medium";
  codeLigatures?: boolean;
  /** Remembered non-special palette for backward-compatible fallback. */
  lastStandardPalette?: StandardPaletteId;
  /** Remembered light-compatible palette for smart light/dark toggle pairing. */
  lastLightPalette?: PaletteId;
  /** Remembered dark-compatible palette for smart light/dark toggle pairing. */
  lastDarkPalette?: PaletteId;
  /** Legacy flag retained for migration from v0.23.0-dev; palette === "prism" is authoritative. */
  prism?: boolean;
  prismMatrix?: boolean;
  prismSnow?: boolean;
  prismDashboard?: boolean;
}

export interface PrismVisualConfig {
  enabled: boolean;
  matrix: boolean;
  snow: boolean;
  dashboard: boolean;
}

export interface ActiveThemeState {
  readonly palette: PaletteId;
  readonly themeDef: ThemeDefinition<PaletteId>;
  readonly effectiveScheme: "light" | "dark";
  readonly visualMode?: SpecialVisualMode;
  readonly capabilities: ThemeCapabilities;
  readonly fx: Record<ThemeFxOptionKey, boolean>;
}

export function resolveActiveTheme(prefs: AppearancePrefs, scheme: "light" | "dark" = "dark"): ActiveThemeState {
  const style = resolveAppearanceStyle(prefs, scheme);
  const palette: PaletteId = prefs.details?.prism === true ? "prism" : style.palette;
  const themeDef = getThemeDefinition(palette);
  const effectiveScheme: "light" | "dark" = themeDef.schemes.includes(scheme) ? scheme : themeDef.schemes[0] ?? "dark";
  const d = prefs.details;
  const fx: Record<ThemeFxOptionKey, boolean> = {
    prismMatrix: d?.prismMatrix !== false,
    prismSnow: d?.prismSnow === true,
    prismDashboard: d?.prismDashboard !== false
  };
  return {
    palette,
    themeDef,
    effectiveScheme,
    visualMode: themeDef.visualMode,
    capabilities: themeDef.capabilities,
    fx
  };
}

export function resolvePrismConfig(prefs: AppearancePrefs, scheme: "light" | "dark" = "dark"): PrismVisualConfig {
  const active = resolveActiveTheme(prefs, scheme);
  return {
    enabled: Boolean(active.visualMode),
    matrix: active.fx.prismMatrix,
    snow: active.fx.prismSnow,
    dashboard: active.fx.prismDashboard
  };
}

function cleanDetails(details: AppearanceDetails): AppearanceDetails | undefined {
  const next: AppearanceDetails = {};
  for (const [k, v] of Object.entries(details) as [keyof AppearanceDetails, unknown][]) {
    if (v !== undefined) (next as Record<string, unknown>)[k] = v;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function selectPalettePrefs(
  prefs: AppearancePrefs,
  scheme: "light" | "dark",
  nextPalette: PaletteId
): AppearancePrefs {
  const targetDef = getThemeDefinition(nextPalette);
  const separate = Boolean(prefs.details?.separate);
  const targetSlot: "light" | "dark" =
    !supportsColorScheme(nextPalette, scheme)
      ? (targetDef.schemes[0] ?? "dark")
      : scheme;
  const currentStyle = resolveAppearanceStyle(prefs, targetSlot);
  const activeStyle = resolveAppearanceStyle(prefs, scheme);
  const nextDetails: AppearanceDetails = { ...(prefs.details ?? {}) };
  const hadLegacyPrism = nextDetails.prism === true;
  delete nextDetails.prism;

  // Remember the outgoing palette under its current scheme slot before switching,
  // and update ONLY the active target scheme slot so opposite-scheme optical memory stays intact.
  if (supportsColorScheme(activeStyle.palette, scheme)) {
    if (scheme === "light") nextDetails.lastLightPalette = activeStyle.palette;
    else nextDetails.lastDarkPalette = activeStyle.palette;
  }
  if (isStandardPalette(nextPalette)) {
    nextDetails.lastStandardPalette = nextPalette;
    if (targetSlot === "light") nextDetails.lastLightPalette = nextPalette;
    else nextDetails.lastDarkPalette = nextPalette;
  } else {
    if (isStandardPalette(activeStyle.palette)) {
      nextDetails.lastStandardPalette = activeStyle.palette;
    } else if (isStandardPalette(currentStyle.palette)) {
      nextDetails.lastStandardPalette = currentStyle.palette;
    }
    if (supportsColorScheme(nextPalette, "light")) {
      nextDetails.lastLightPalette = nextPalette;
    }
    if (supportsColorScheme(nextPalette, "dark")) {
      nextDetails.lastDarkPalette = nextPalette;
    }
  }

  const nextTheme: ColorSchemePref =
    !supportsColorScheme(nextPalette, scheme) ? targetSlot : prefs.theme;
  const base: AppearancePrefs = {
    ...prefs,
    theme: nextTheme,
    details: cleanDetails(nextDetails)
  };

  // Re-clicking the already active palette preserves user custom colors.
  if (currentStyle.palette === nextPalette && !hadLegacyPrism) {
    return base;
  }
  return changeAppearanceStyle(base, targetSlot, { palette: nextPalette, colors: undefined });
}

export function selectColorSchemePrefs(
  prefs: AppearancePrefs,
  nextTheme: ColorSchemePref,
  browserDark: boolean,
  macScheme?: "light" | "dark" | null
): AppearancePrefs {
  const currentResolved = resolveColorScheme(prefs.theme, browserDark, macScheme);
  const currentActive = resolveActiveTheme(prefs, currentResolved);
  const targetResolved = resolveColorScheme(nextTheme, browserDark, macScheme);
  const nextDetails: AppearanceDetails = { ...(prefs.details ?? {}) };
  const hadLegacyPrism = nextDetails.prism === true;
  delete nextDetails.prism;

  // Record outgoing theme into its scheme slot so toggling back restores it seamlessly.
  if (supportsColorScheme(currentActive.palette, currentResolved)) {
    if (currentResolved === "light") nextDetails.lastLightPalette = currentActive.palette;
    else nextDetails.lastDarkPalette = currentActive.palette;
  }

  const base: AppearancePrefs = {
    ...prefs,
    theme: nextTheme,
    details: cleanDetails(nextDetails)
  };

  const targetStyle = resolveAppearanceStyle(base, targetResolved);
  const remembered = targetResolved === "light" ? nextDetails.lastLightPalette : nextDetails.lastDarkPalette;
  const shouldRestoreRemembered =
    targetResolved !== currentResolved &&
    Boolean(remembered && supportsColorScheme(remembered, targetResolved) && remembered !== targetStyle.palette);
  if (shouldRestoreRemembered && remembered) {
    return prefs.details?.separate
      ? changeAppearanceStyle(base, targetResolved, { palette: remembered })
      : { ...base, palette: remembered };
  }
  if (!supportsColorScheme(targetStyle.palette, targetResolved)) {
    const fallback: PaletteId =
      remembered && supportsColorScheme(remembered, targetResolved)
        ? remembered
        : (nextDetails.lastStandardPalette ?? "jade");
    return prefs.details?.separate
      ? changeAppearanceStyle(base, targetResolved, { palette: fallback })
      : { ...base, palette: fallback };
  }
  return hadLegacyPrism || nextDetails.lastLightPalette !== prefs.details?.lastLightPalette || nextDetails.lastDarkPalette !== prefs.details?.lastDarkPalette
    ? base
    : { ...prefs, theme: nextTheme };
}

export function toggleQuickThemePrefs(
  prefs: AppearancePrefs,
  browserDark: boolean,
  macScheme?: "light" | "dark" | null
): AppearancePrefs {
  const currentResolved = resolveColorScheme(prefs.theme, browserDark, macScheme);
  const active = resolveActiveTheme(prefs, currentResolved);
  if (active.themeDef.darkOnly) {
    return selectColorSchemePrefs(prefs, "light", browserDark, macScheme);
  }
  if (active.themeDef.lightOnly) {
    return selectColorSchemePrefs(prefs, "dark", browserDark, macScheme);
  }
  const nextTheme = computeQuickThemeToggle(prefs.theme, browserDark, macScheme);
  return selectColorSchemePrefs(prefs, nextTheme, browserDark, macScheme);
}

export function toggleThemeFxOptionPrefs(
  prefs: AppearancePrefs,
  key: ThemeFxOptionKey,
  value: boolean
): AppearancePrefs {
  return {
    ...prefs,
    details: { ...(prefs.details ?? {}), [key]: value }
  };
}

export const TERMINAL_THEMES = {
  light: { background: "#f6f8fa", foreground: "#202932", accent: "#0f6e64", red: "#a63328", green: "#25623b", yellow: "#925505", blue: "#2b5d9c", magenta: "#72469c" },
  dark: { background: "#141a20", foreground: "#e5edf4", accent: "#70d3c4", red: "#f38d84", green: "#78c99b", yellow: "#edbb77", blue: "#9abdf3", magenta: "#cfa6e6" }
} as const;

export interface AppearancePrefs {
  theme: ColorSchemePref;
  palette: PaletteId;
  uiFont: UiFontId;
  monoFont: MonoFontId;
  fontSize: FontSizeId;
  details?: AppearanceDetails;
}

export const THEME_STORAGE_KEY = "pi-web-color-scheme";
export const PALETTE_STORAGE_KEY = "pi-web-palette";
export const UI_FONT_STORAGE_KEY = "pi-web-ui-font";
export const MONO_FONT_STORAGE_KEY = "pi-web-mono-font";
export const FONT_SIZE_STORAGE_KEY = "pi-web-font-size";
const APPEARANCE_DETAILS_KEY = "pi-studio-appearance-details:v1";

export const APPEARANCE_STORAGE_KEYS = [
  THEME_STORAGE_KEY,
  PALETTE_STORAGE_KEY,
  UI_FONT_STORAGE_KEY,
  MONO_FONT_STORAGE_KEY,
  FONT_SIZE_STORAGE_KEY,
  APPEARANCE_DETAILS_KEY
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
    label: "Sora（默认）",
    subtitle: "Sora 搭配苹方与系统中文字体",
    sample: "静谧编辑室 · Quiet Workbench",
    cssStack: "var(--font-sora)"
  },
  {
    id: "inter",
    label: "Inter",
    subtitle: "Inter 搭配苹方清晰无衬线",
    sample: "静谧编辑室 · Quiet Workbench",
    cssStack: "var(--font-inter)"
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
    sample: "const pi = rpc('1.9.0');",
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
 * Resolves the chosen scheme, with the browser preference as the fallback for macOS.
 */
export function resolveColorScheme(pref: ColorSchemePref, browserDark: boolean, macScheme?: "light" | "dark" | null): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  if (pref === "macos" && macScheme) return macScheme;
  return browserDark ? "dark" : "light";
}

/**
 * Two-state quick toggle for space-constrained UI chrome:
 * Always flips to the opposite of the currently *rendered* scheme.
 * If the target matches the OS preference, reverts to "system" (clearing the override)
 * so we don't invisibly pin against future OS transitions.
 */
export function computeQuickThemeToggle(
  currentPref: ColorSchemePref,
  browserDark: boolean,
  macScheme?: "light" | "dark" | null
): ColorSchemePref {
  const rendered = resolveColorScheme(currentPref, browserDark, macScheme);
  const target: "light" | "dark" = rendered === "dark" ? "light" : "dark";
  if (currentPref === "macos") return target;
  const osTheme: "light" | "dark" = browserDark ? "dark" : "light";
  return target === osTheme ? "system" : target;
}

function appearanceStorage(): Storage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

/**
 * Reads appearance preferences from storage, validating each entry and falling back cleanly.
 */
export function readStoredAppearance(
  storage: Pick<Storage, "getItem"> | undefined = appearanceStorage()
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
      theme: rawTheme === "light" || rawTheme === "dark" || rawTheme === "macos" ? rawTheme : "system",
      palette: palette?.id ?? DEFAULT_APPEARANCE.palette,
      uiFont: rawUiFont && UI_FONT_SET.has(rawUiFont) ? (rawUiFont as UiFontId) : "system",
      monoFont:
        rawMonoFont && MONO_FONT_SET.has(rawMonoFont) ? (rawMonoFont as MonoFontId) : "system-mono",
      fontSize:
        rawFontSize && FONT_SIZE_SET.has(rawFontSize) ? (rawFontSize as FontSizeId) : "default",
      ...readDetails(storage.getItem(APPEARANCE_DETAILS_KEY))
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
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined = appearanceStorage()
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
    if (prefs.details && Object.keys(prefs.details).length) storage.setItem(APPEARANCE_DETAILS_KEY, JSON.stringify(prefs.details));
    else storage.removeItem(APPEARANCE_DETAILS_KEY);
  } catch {
    // Ignore storage quota or sandbox restriction
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function member<T extends string>(value: unknown, options: readonly T[]): T | undefined {
  return typeof value === "string" && options.includes(value as T) ? value as T : undefined;
}

function inSet<T extends string>(value: unknown, options: ReadonlySet<string>): T | undefined {
  return typeof value === "string" && options.has(value) ? value as T : undefined;
}

function clean<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

const hex = (value: unknown) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined;
const bounded = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined;

function normalizePaletteId(raw: unknown): PaletteId | undefined {
  if (typeof raw !== "string") return undefined;
  const direct = PALETTES.find((palette) => palette.id === raw)?.id;
  if (direct) return direct;
  // Gracefully migrate retired standard palettes from older installs to Jade.
  if (raw === "amber" || raw === "iris") return "jade";
  return undefined;
}

function parseStyle(value: unknown): AppearanceStyle {
  const style = asRecord(value);
  const colors = asRecord(style.colors);
  const parsedColors = clean({ background: hex(colors.background), foreground: hex(colors.foreground), accent: hex(colors.accent) });
  return clean({
    palette: normalizePaletteId(style.palette),
    colors: Object.keys(parsedColors).length ? parsedColors : undefined,
    uiFont: inSet<UiFontId>(style.uiFont, UI_FONT_SET),
    bodyFont: style.bodyFont === "inherit" ? "inherit" : inSet<UiFontId>(style.bodyFont, UI_FONT_SET),
    monoFont: inSet<MonoFontId>(style.monoFont, MONO_FONT_SET)
  });
}

function parseDetails(value: unknown): AppearanceDetails | undefined {
  const details = asRecord(value);
  const variants = asRecord(details.variants);
  const { bodyFont, colors } = parseStyle(details);
  const result: AppearanceDetails = clean({
    bodyFont,
    colors,
    separate: typeof details.separate === "boolean" ? details.separate : undefined,
    variants: details.variants ? { light: parseStyle(variants.light), dark: parseStyle(variants.dark) } : undefined,
    density: inSet<FontSizeId>(details.density, FONT_SIZE_SET),
    uiSize: bounded(details.uiSize, 12, 24),
    proseSize: bounded(details.proseSize, 13, 28),
    codeSize: bounded(details.codeSize, 11, 24),
    terminalSize: bounded(details.terminalSize, 11, 24),
    proseLineHeight: bounded(details.proseLineHeight, 1.4, 2.2),
    width: member(details.width, ["standard", "wide", "full"]),
    previewWidth: member(details.previewWidth, ["fit", "reading"]),
    contrast: member(details.contrast, ["high"]),
    motion: member(details.motion, ["reduce"]),
    diff: member(details.diff, ["signs"]),
    sidebar: member(details.sidebar, ["translucent"]),
    spellcheck: typeof details.spellcheck === "boolean" ? details.spellcheck : undefined,
    smartPunctuation: details.smartPunctuation === true ? true : undefined,
    pointer: details.pointer === true ? true : undefined,
    terminalTheme: member(details.terminalTheme, ["light", "dark"]),
    uiWeight: member(details.uiWeight, ["medium"]),
    codeLigatures: typeof details.codeLigatures === "boolean" ? details.codeLigatures : undefined,
    lastStandardPalette: member(
      details.lastStandardPalette === "amber" || details.lastStandardPalette === "iris" ? "jade" : details.lastStandardPalette,
      ["jade", "blueprint"]
    ),
    lastLightPalette: normalizePaletteId(details.lastLightPalette),
    lastDarkPalette: normalizePaletteId(details.lastDarkPalette),
    prism: details.prism === true ? true : undefined,
    prismMatrix: typeof details.prismMatrix === "boolean" ? details.prismMatrix : undefined,
    prismSnow: typeof details.prismSnow === "boolean" ? details.prismSnow : undefined,
    prismDashboard: typeof details.prismDashboard === "boolean" ? details.prismDashboard : undefined
  });
  return Object.keys(result).length ? result : undefined;
}

function readDetails(raw: string | null): Pick<AppearancePrefs, "details"> {
  if (!raw) return {};
  try {
    const details = parseDetails(JSON.parse(raw));
    return details ? { details } : {};
  } catch {
    return {};
  }
}

export function resolveAppearanceStyle(prefs: AppearancePrefs, scheme: "light" | "dark") {
  const details = prefs.details;
  const mode = details?.separate ? details.variants?.[scheme] : undefined;
  const bodyFont = mode?.bodyFont ?? details?.bodyFont;
  return {
    palette: mode?.palette ?? prefs.palette,
    uiFont: mode?.uiFont ?? prefs.uiFont,
    bodyFont: bodyFont === "inherit" ? undefined : bodyFont,
    monoFont: mode?.monoFont ?? prefs.monoFont,
    colors: mode?.colors ?? (mode ? undefined : details?.colors)
  };
}

export function changeAppearanceStyle(
  prefs: AppearancePrefs, scheme: "light" | "dark", patch: AppearanceStyle
): AppearancePrefs {
  const { palette, uiFont, monoFont, ...details } = patch;
  if (!prefs.details?.separate) {
    return {
      ...prefs, palette: palette ?? prefs.palette, uiFont: uiFont ?? prefs.uiFont, monoFont: monoFont ?? prefs.monoFont,
      details: { ...prefs.details, ...details }
    };
  }
  const variants = prefs.details.variants ?? { light: {}, dark: {} };
  return { ...prefs, details: { ...prefs.details, variants: { ...variants, [scheme]: { ...variants[scheme], ...patch } } } };
}

export function serializeAppearance(prefs: AppearancePrefs): string {
  return JSON.stringify({ version: 1, appearance: prefs }, null, 2);
}

export function parseAppearance(raw: string): AppearancePrefs | null {
  try {
    const file = asRecord(JSON.parse(raw));
    const appearance = asRecord(file.appearance);
    const style = parseStyle(appearance);
    const theme = member(appearance.theme, ["light", "dark", "system", "macos"]);
    if (file.version !== 1 || !theme || !style.palette || !style.uiFont || !style.monoFont) return null;
    return {
      theme, palette: style.palette, uiFont: style.uiFont, monoFont: style.monoFont,
      fontSize: inSet<FontSizeId>(appearance.fontSize, FONT_SIZE_SET) ?? "default",
      details: parseDetails(appearance.details)
    };
  } catch {
    return null;
  }
}

function rgb(hexColor: string): [number, number, number] {
  const raw = hexColor.slice(1);
  return [0, 2, 4].map(index => parseInt(raw.slice(index, index + 2), 16)) as [number, number, number];
}

function luminance(color: string): number {
  const [r, g, b] = rgb(color).map(channel => {
    const linear = channel / 255;
    return linear <= 0.04045 ? linear / 12.92 : ((linear + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrastRatio(a: string, b: string): number {
  const first = luminance(a), second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

const mixColor = (a: string, b: string, fraction: number) => {
  const target = rgb(b);
  return "#" + rgb(a).map((channel, index) =>
    Math.round(channel * (1 - fraction) + target[index]! * fraction).toString(16).padStart(2, "0")
  ).join("");
};

function readableColor(color: string, background: string, minimum: number, alternate = background) {
  const score = (value: string) => Math.min(contrastRatio(value, background), contrastRatio(value, alternate));
  if (score(color) >= minimum) return color;
  const target = score("#000000") >= score("#ffffff") ? "#000000" : "#ffffff";
  for (let i = 1; i < 20; i++) {
    const adjusted = mixColor(color, target, i / 20);
    if (score(adjusted) >= minimum) return adjusted;
  }
  return target;
}

export function resolveCustomColors(background: string, foreground: string, accent: string, high = false) {
  const ratio = high ? 7 : 4.5;
  const neutral = contrastRatio("#000000", background) >= contrastRatio("#ffffff", background) ? "#000000" : "#ffffff";
  const canvas = high ? readableColor(background, neutral, ratio) : background;
  const ink = readableColor(foreground, canvas, ratio);
  const tint = (amount: number) => {
    const color = mixColor(canvas, ink, amount);
    return contrastRatio(ink, color) >= ratio ? color : canvas;
  };
  const rail = tint(0.04);
  const raised = tint(0.055);
  const surface = raised === canvas ? rail : raised;
  const readable = (color: string) => readableColor(color, canvas, ratio, surface);
  return {
    background: canvas, ink, accent: readable(accent), surface,
    rail,
    muted: readable(mixColor(ink, canvas, high ? 0.10 : 0.25)),
    border: mixColor(canvas, ink, high ? 0.57 : 0.22)
  };
}

export function prefersReducedMotion() {
  return typeof window !== "undefined" &&
    (document.documentElement.dataset.motion === "reduce" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true);
}

export function subscribeReducedMotion(onChange: (reduced: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  let last = prefersReducedMotion();
  const notify = () => {
    const next = prefersReducedMotion();
    if (next !== last) {
      last = next;
      onChange(next);
    }
  };
  const mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  mq?.addEventListener("change", notify);
  const observer = typeof MutationObserver !== "undefined"
    ? new MutationObserver(notify)
    : null;
  observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
  return () => {
    mq?.removeEventListener("change", notify);
    observer?.disconnect();
  };
}

const customTokens = ["canvas", "rail", "surface", "ink", "ink-2", "accent", "line", "success", "info", "warn", "danger",
  "tok-comment", "tok-keyword", "tok-string", "tok-number", "tok-type", "tok-attr"] as const;

export function applyAppearanceToDocument(
  prefs: AppearancePrefs,
  scheme = resolveColorScheme(prefs.theme, typeof window !== "undefined" && (window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false))
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.style.removeProperty("--initial-canvas");
  const style = resolveAppearanceStyle(prefs, scheme);
  const active = resolveActiveTheme(prefs, scheme);
  const { details } = prefs;
  const lockedScheme = !active.themeDef.schemes.includes(scheme);
  const effectiveScheme = active.effectiveScheme;
  const set = (name: string, value: string | undefined) => {
    if (value === undefined) delete root.dataset[name];
    else root.dataset[name] = value;
  };
  const singleScheme = active.themeDef.schemes.length === 1;
  set("theme", lockedScheme || singleScheme ? effectiveScheme : prefs.theme === "system" ? undefined : effectiveScheme);
  set("visualMode", active.visualMode);
  set("palette", active.palette === "jade" ? undefined : active.palette);
  set("uiFont", style.uiFont === "system" ? undefined : style.uiFont);
  set("monoFont", style.monoFont === "system-mono" ? undefined : style.monoFont);
  set("fontSize", prefs.fontSize === "default" ? undefined : prefs.fontSize);
  set("density", details?.density ?? (prefs.fontSize === "default" ? undefined : prefs.fontSize));
  set("readingWidth", details?.width);
  set("previewWidth", details?.previewWidth);
  set("motion", details?.motion);
  set("contrast", details?.contrast);
  set("diffMarkers", details?.diff);
  set("sidebarSurface", details?.sidebar);
  set("pointerCursor", details?.pointer ? "" : undefined);
  set("uiWeight", details?.uiWeight);
  set("codeLigatures", details?.codeLigatures === undefined ? undefined : String(details.codeLigatures));

  document
    .querySelector('meta[name="color-scheme"]')
    ?.setAttribute("content", singleScheme ? effectiveScheme : prefs.theme === "system" ? "light dark" : effectiveScheme);
  syncThemeFavicon(active.palette);
  syncDesktopThemeIcon(active.palette);

  const css = (name: string, value?: string) => {
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  };
  const rem = (size?: number) => size === undefined ? undefined : `${size / 16}rem`;
  css("--custom-ui-size", rem(details?.uiSize));
  css("--custom-prose-size", rem(details?.proseSize));
  css("--custom-code-size", rem(details?.codeSize));
  css("--custom-prose-leading", details?.proseLineHeight?.toString());
  const body = UI_FONT_PRESETS.find(preset => preset.id === style.bodyFont);
  css("--custom-body-font", style.bodyFont === "monospace-ui" ? "var(--font-mono), system-ui, sans-serif" : body?.cssStack);

  set("customColors", undefined);
  for (const token of customTokens) css(`--custom-${token}`);
  if (!active.capabilities.customColors || (!Object.keys(style.colors ?? {}).length && !details?.contrast)) return;
  // Read the selected stock palette before applying the user's overrides.
  const stock = getComputedStyle(root);
  const base = (token: string, fallback: string) => hex(stock.getPropertyValue(`--${token}`).trim()) ?? fallback;
  const background = style.colors?.background ?? base("canvas", scheme === "dark" ? "#111215" : "#ffffff");
  const foreground = style.colors?.foreground ?? base("ink", scheme === "dark" ? "#ffffff" : "#121820");
  const accent = style.colors?.accent ?? base("accent", "#0f6e64");
  const colors = resolveCustomColors(background, foreground, accent, details?.contrast === "high");
  const derived: Record<string, string> = {
    canvas: colors.background, rail: colors.rail, surface: colors.surface,
    ink: colors.ink, "ink-2": colors.muted, accent: colors.accent, line: colors.border
  };
  for (const token of customTokens) {
    const value = derived[token] ?? readableColor(base(token, colors.ink), colors.background, 4.5, colors.surface);
    css(`--custom-${token}`, value);
  }
  set("customColors", "");
  if (details?.contrast === "high") {
    // The blocking startup script can reuse the resolved canvas before the UI
    // mounts. Tie the value to the mode's inputs so imported or edited colors
    // never reuse a different appearance's cached canvas.
    try {
      const key = `pi-studio-appearance-canvas:${scheme}`;
      const value = JSON.stringify([style.palette, style.colors?.background ?? null, colors.background]);
      if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
    } catch {
      // Appearance still works when the browser blocks storage.
    }
  }
}
