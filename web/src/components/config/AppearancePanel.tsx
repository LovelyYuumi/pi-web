import type { ComponentChildren, ComponentProps } from "preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  type AppearanceDetails, type AppearancePrefs, type AppearanceStyle, type MonoFontId, type ThemeColors, type ThemeFxOptionKey, type UiFontId,
  changeAppearanceStyle, contrastRatio, DEFAULT_APPEARANCE, FONT_SIZE_PRESETS, MONO_FONT_PRESETS, PALETTES, parseAppearance,
  resolveActiveTheme, resolveAppearanceStyle, resolveColorScheme, resolveCustomColors, selectColorSchemePrefs, selectPalettePrefs,
  serializeAppearance, TERMINAL_THEMES, toggleThemeFxOptionPrefs, UI_FONT_PRESETS
} from "../../lib/appearance";
import type { MacAppearance } from "../../lib/use-mac-appearance";
import {
  BUILTIN_PROFILES, isAppearanceProfileApplied, PROFILE_LIMIT, PROFILES_KEY, readAppearanceProfiles,
  type SavedProfile
} from "../../lib/appearance-profiles";
import { type AppearanceState, profileEnabled, toggleProfile } from "../../lib/appearance-state";
import { uiText, useLanguage } from "../../lib/i18n";
import { SafeMarkdown } from "../../lib/markdown";
import { BookOpenIcon, CheckIcon, CodeIcon, GlobeIcon, MonitorIcon, PaletteIcon, SlidersIcon } from "../Icons";
import { LanguageSelect } from "../LanguageSelect";
import { Select } from "../Select";
import { ConfigBlock, ConfigGroup, SettingHelp, SettingOptions, SettingRow, ToggleSwitch } from "./SettingControls";
import type { SafeModelInfo } from "@shared/types";
import type { ConfigPanelId, SaveDefaultPermission } from "./types";
import type { AppearanceTab, SettingLink } from "./settings-search";
import { ThemeGallery, SettingsHome } from "./SettingsHome";
import "../../styles/appearance.css";

interface AppearancePanelProps {
  general: boolean;
  onSaveDefaultPermission: SaveDefaultPermission;
  models: SafeModelInfo[];
  tab: AppearanceTab;
  onTab: (tab: AppearanceTab) => void;
  navigate: (id: ConfigPanelId, link?: SettingLink) => void;
  appearanceState: AppearanceState;
  browserDark: boolean;
  macAppearance?: MacAppearance;
  onChangeAppearance: (patch: Partial<AppearancePrefs>) => void;
  onReplaceAppearance: (next: AppearanceState) => void;
  onUndoAppearance?: () => void;
}

type SelectOption<T extends string> = readonly [T, string];
const SCHEMES = [["system", "跟随浏览器"], ["light", "浅色"], ["dark", "深色"]] as const;
const FONT_OPTIONS = UI_FONT_PRESETS.map(preset => [preset.id, preset.label] as const);
const MONO_OPTIONS = MONO_FONT_PRESETS.map(preset => [preset.id, preset.label] as const);
const DENSITY_OPTIONS = FONT_SIZE_PRESETS.map(preset => [preset.id, preset.label] as const);
const SURFACES = [["chat", "对话"], ["workbench", "文档预览"], ["code", "代码审查"], ["terminal", "终端"]] as const;
type Surface = typeof SURFACES[number][0];
const COLOR_FIELDS = [["accent", "强调色"], ["background", "背景"], ["foreground", "主要文字"]] as const;
const APPEARANCE_HELP = {
  "实时排版与配色预览": "切换对话、文档、代码审查或终端样例查看设置效果。窄屏预览只缩小样例，实际行宽取决于窗口和工作台宽度。",
  "明暗模式": "「跟随浏览器」使用浏览器报告的颜色模式。「跟随本机 macOS」读取运行 Pi Studio 的 Mac 的系统外观。浅色和深色可以单独固定 Pi Studio 的配色。",
  "分别设置浅色和深色模式": "开启后，可分别保存两种模式的色彩主题、自定义颜色和字体。字号、行宽和输入偏好由两种模式共用。",
  "正在编辑的模式": "选择要修改哪套配色和字体。上方预览会跟随这项选择，应用本身仍按明暗模式设置显示。",
  "色彩主题": "为背景、侧栏、文字、强调色和代码高亮选一套配色。切换配色会清除当前编辑模式的自定义颜色。",
  "强调色": "用于选中状态、主按钮、链接和焦点等提示。应用会按背景调整颜色，以提高可读性。",
  "背景": "更改应用主背景，并生成与它搭配的侧栏和浮层颜色。高对比度可能微调你选的颜色。",
  "主要文字": "更改正文和主要界面文字的颜色。应用会为文字及次要信息选择与背景有足够对比度的颜色。",
  "界面字体": "用于导航、菜单、按钮及设置。内容字体设为「与界面字体相同」时，正文也会跟随。依赖本机的字体不可用时会自动回退。",
  "内容字体": "用于对话、消息输入区和工作台 Markdown 正文。可以给长文选衬线字体，同时保留原来的界面字体。",
  "代码与终端等宽字体": "用于代码、文件源码、差异视图和交互 Shell。部分字体需本机已安装，否则会使用后备等宽字体。",
  "界面密度": "调整控件高度及部分列表的间距。紧凑能在同一屏放下更多操作，舒展留出更多空间。正文大小应在内容字号里调整。",
  "界面字号": "调整菜单、导航和控件使用的基础字号。不同级别的文字仍有字号区分。清空输入可恢复默认。",
  "内容字号": "调整 AI 回答和工作台 Markdown 正文的字号。长文不好读时，可以单独调大。清空输入可恢复默认。",
  "代码字号": "调整行内代码、代码块、文件源码和差异视图中的文字。交互 Shell 请用终端字号。清空输入可恢复默认。",
  "终端字号": "调整交互 Shell 的文字大小。增大字号后，同样的窗格内会显示更少的行和列。清空输入可恢复默认。",
  "正文行高": "调整回答与 Markdown 文档的行间距。数值越大，文字行之间越疏。清空输入可恢复默认。",
  "界面文字粗细": "调整界面里默认字重的文字。中等比常规更醒目，标题和正文仍各用自己的字重。",
  "代码字体连字": "控制正文代码和工作台源码、差异中的连字。支持的字体可将 =>、!== 等显示为组合字形，复制的字符保持原样。默认由字体决定。",
  "对话阅读宽度": "标准适合读长文，宽版给表格和代码更多空间，全宽利用对话栏的可用宽度。窄窗口和分栏下，三档可能看起来相同。",
  "工作台 Markdown 宽度": "「随工作台」让文档预览跟随窗格变宽。「舒适行宽」将正文居中并限制每行长度。只影响 Markdown 预览。",
  "减少动态效果": "缩短界面动画和过渡，减少滚动跳转和侧栏重排的动画，并停用 Shell 光标闪烁。跟随系统使用设备的减少动态效果偏好。",
  "高对比度": "拉开正文、次要文字、强调色和背景的明暗差距，并突出键盘焦点。应用可能微调自定义颜色以提高可读性。",
  "半透明侧栏": "给项目与会话侧栏使用带透明度的背景，柔化它与应用底色的界线。在纯色背景上效果较轻，系统强制配色时由系统接管。",
  "差异标记": "「颜色与符号」同时显示增删底色和 +/−。「符号」只用符号区分增删，文件内容和普通代码语法高亮仍然保留。",
  "终端配色": "为工作台「交互 Shell」单独选择浅色或深色。跟随主题会使用应用的背景、前景和终端颜色。",
  "手形光标": "鼠标悬停在可点击的按钮、链接或展开项时显示手形。文字输入区仍保留文本光标。",
  "中文智能标点": "在消息输入框中直接键入中文后，半角逗号、句号等会转为中文标点。粘贴内容、Markdown 代码和带斜杠的路径会跳过转换。",
  "消息输入框拼写检查": "控制是否让浏览器标记消息草稿里可能拼错的词。浏览器默认沿用本机设置，启用后的词典和提示由浏览器决定。",
  "外观方案": "长文阅读放大正文，代码审查放大代码和终端文字，高对比增强对比度并减少动效。多个方案可以同时开启，冲突时以后开启的为准。取消方案时会保留其他方案和你后续手动调整的值。",
  "界面语言": "切换 Pi Studio 菜单、设置与使用指南的显示语言。会话、文件和终端输出保留原文。",
} as const;

const DEFAULT_SWATCH = { background: "#ffffff", foreground: "#121820", accent: "#0f6e64" };

type HelpTopic = keyof typeof APPEARANCE_HELP;

function AppearanceHelp({ topic }: { topic: HelpTopic }) {
  return <SettingHelp label={uiText(topic)} text={uiText(APPEARANCE_HELP[topic])} />;
}

function AppearanceRow({ label, ...props }: Omit<ComponentProps<typeof SettingRow>, "label" | "help"> & { label: HelpTopic }) {
  return <SettingRow {...props} label={uiText(label)} help={uiText(APPEARANCE_HELP[label])} />;
}

function Segmented<T extends string>({ legend, options, value, onChange }: {
  legend: string; options: readonly SelectOption<T>[]; value: T; onChange: (next: T) => void;
}) {
  return <SettingOptions ariaLabel={uiText(legend)} value={value} onChange={onChange}
    options={options.map(([id, label]) => ({ id, label: uiText(label) }))} />;
}

function Choice<T extends string>({ label, options, value, onChange }: {
  label: string; options: readonly SelectOption<T>[]; value: T; onChange: (next: T) => void;
}) {
  const id = useId();
  return <Select id={id} label={uiText(label)} value={value} onChange={onChange}
    options={options.map(([value, name]) => ({ value, label: uiText(name) }))} />;
}

function NumberSetting({ label, value, fallback, min, max, step = 1, unit = "px", onChange }: {
  label: HelpTopic; value?: number; fallback: number; min: number; max: number; step?: number; unit?: string;
  onChange: (next: number | undefined) => void;
}) {
  const commit = (input: HTMLInputElement) => {
    if (!input.value) { onChange(undefined); return; }
    if (!input.validity.valid || !Number.isFinite(input.valueAsNumber)) {
      input.value = value?.toString() ?? "";
      return;
    }
    onChange(input.valueAsNumber);
  };
  return <AppearanceRow label={label} control={
    <div class="cfg-toolbar appearance-number">
      <input class="cfg-input" type="number" key={String(value)} aria-label={uiText(label)} defaultValue={value}
        placeholder={String(fallback)} min={min} max={max} step={step}
        onBlur={event => commit(event.currentTarget)}
        onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      {unit ? <span aria-hidden="true">{unit}</span> : null}
    </div>
  } />;
}

function ColorSetting({ name, label, value, isCustom, onChange }: {
  name: keyof ThemeColors; label: HelpTopic; value: string; isCustom: boolean; onChange: (value?: string) => void;
}) {
  return <AppearanceRow label={label} control={
    <div class="cfg-toolbar appearance-color-field">
      <input class="cfg-input" type="color" aria-label={uiText("选择{0}", uiText(label))} value={value}
        onInput={event => onChange(event.currentTarget.value)} />
      <input class="cfg-input" type="text" key={value} aria-label={uiText("{0}十六进制颜色", uiText(label))} defaultValue={value.toUpperCase()}
        pattern="#[0-9A-Fa-f]{6}" maxLength={7} spellcheck={false}
        onBlur={event => {
          const field = event.currentTarget;
          const next = field.value.toLowerCase();
          if (field.validity.valid && next && next !== value.toLowerCase()) onChange(next);
          field.value = (field.validity.valid && next ? next : value).toUpperCase();
        }}
        onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
      />
      <button type="button" class="btn-secondary" aria-label={uiText("重置{0}", uiText(label))}
        disabled={!isCustom} onClick={() => onChange()}>{uiText("重置")}</button>
    </div>
  } key={name} />;
}

function SettingsDisclosure({ label, children, inset = false }: { label: string; children: ComponentChildren; inset?: boolean }) {
  return <details class="cfg-source-details appearance-disclosure">
    <summary>{uiText(label)}</summary>
    <div class={inset ? "cfg-inset-list" : "appearance-disclosure-actions"}>{children}</div>
  </details>;
}

function ProfileButton({ label, applied, onClick, toggle }: { label: string; applied: boolean; onClick: () => void; toggle?: boolean }) {
  const statusId = useId();
  return <button type="button" class="btn-secondary appearance-profile-button"
    data-applied={applied || undefined} aria-pressed={toggle ? applied : undefined}
    aria-describedby={applied && !toggle ? statusId : undefined} onClick={onClick}>
    <span>{label}</span>
    <span class="appearance-profile-check" aria-hidden="true"><CheckIcon size={15} /></span>
    {applied && !toggle && <span id={statusId} hidden>{uiText("当前设置符合此方案")}</span>}
  </button>;
}

export function AppearancePanel({ general, onSaveDefaultPermission, models, tab, onTab, navigate, appearanceState, browserDark, macAppearance, onChangeAppearance, onReplaceAppearance, onUndoAppearance }: AppearancePanelProps) {
  const { appearance } = appearanceState;
  const language = useLanguage();
  const [editingScheme, setEditingScheme] = useState<"light" | "dark">();
  const [surface, setSurface] = useState<Surface>(tab === "input" ? "code" : "chat");
  const [showPreview, setShowPreview] = useState(false);
  const previewId = useId();
  const [narrow, setNarrow] = useState(false);
  const [stock, setStock] = useState(DEFAULT_SWATCH);
  const [status, setStatus] = useState("");
  const [profiles, setProfiles] = useState(readAppearanceProfiles);
  const [profileName, setProfileName] = useState("");
  const swatchRef = useRef<HTMLSpanElement>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const details = appearance.details ?? {};
  const resolved = resolveColorScheme(appearance.theme, browserDark, macAppearance?.scheme);
  const schemes = macAppearance?.supported || appearance.theme === "macos"
    ? [SCHEMES[0], ["macos", "跟随本机 macOS"] as const, SCHEMES[1], SCHEMES[2]] : SCHEMES;
  const schemeLabel = uiText(resolved === "dark" ? "深色" : "浅色");
  const schemeDescription = appearance.theme === "system" ? uiText("浏览器当前报告为{0}。", schemeLabel)
    : appearance.theme === "macos" ? macAppearance?.scheme
      ? uiText("本机 macOS 当前为{0}。", schemeLabel)
      : uiText("暂未读到本机 macOS 外观，当前跟随浏览器。")
    : undefined;
  const scheme = details.separate ? editingScheme ?? resolved : resolved;
  const style = resolveAppearanceStyle(appearance, scheme);
  const activeTheme = resolveActiveTheme(appearance, scheme);
  const effectivePalette = activeTheme.palette;
  const previewScheme: "light" | "dark" = activeTheme.effectiveScheme;
  const builtinProfiles = BUILTIN_PROFILES.map(profile => ({
    profile, applied: profileEnabled(appearanceState, profile, scheme)
  }));
  const activeProfiles = builtinProfiles.filter(({ applied }) => applied).map(({ profile }) => uiText(profile.name));
  const profileStatus = activeProfiles.length
    ? uiText("已开启 {0}", new Intl.ListFormat(language).format(activeProfiles))
    : uiText("未开启内置方案");
  const loadSnapshot = (next: AppearancePrefs) => onReplaceAppearance({ appearance: next, layers: [] });
  const patchDetails = (patch: Partial<AppearanceDetails>) =>
    onChangeAppearance({ details: { ...details, ...patch } });
  const patchStyle = (patch: AppearanceStyle) => onChangeAppearance(changeAppearanceStyle(appearance, scheme, patch));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === PROFILES_KEY) setProfiles(readAppearanceProfiles());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  useLayoutEffect(() => {
    if (!swatchRef.current) return;
    const css = getComputedStyle(swatchRef.current);
    const color = (name: string, fallback: string) => {
      const value = css.getPropertyValue(name).trim();
      return /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
    };
    setStock({ background: color("--canvas", DEFAULT_SWATCH.background),
      foreground: color("--ink", DEFAULT_SWATCH.foreground), accent: color("--accent", DEFAULT_SWATCH.accent) });
  }, [previewScheme, effectivePalette, appearance, browserDark]);

  const selectedColors = { ...stock, ...style.colors };
  const highContrast = details.contrast === "high";
  const hasCustomColors = activeTheme.capabilities.customColors && Boolean(highContrast || Object.values(style.colors ?? {}).some(Boolean));
  const display = resolveCustomColors(selectedColors.background, selectedColors.foreground, selectedColors.accent, highContrast);
  const contrast = Math.min(contrastRatio(display.ink, display.background), contrastRatio(display.ink, display.surface));
  const adjusted = hasCustomColors && (display.ink !== selectedColors.foreground || display.accent !== selectedColors.accent || display.background !== selectedColors.background);
  const switchScheme = (enabled: boolean) => {
    setEditingScheme(resolved);
    patchDetails({
      separate: enabled,
      variants: details.variants ?? {
        light: { palette: appearance.palette, uiFont: appearance.uiFont, monoFont: appearance.monoFont, bodyFont: details.bodyFont },
        dark: { palette: appearance.palette, uiFont: appearance.uiFont, monoFont: appearance.monoFont, bodyFont: details.bodyFont },
        [resolved]: style
      }
    });
  };
  const setColor = (key: keyof ThemeColors, value?: string) => {
    const colors = { ...style.colors };
    if (value) colors[key] = value;
    else delete colors[key];
    patchStyle({ colors });
  };

  const exportFile = () => {
    const url = URL.createObjectURL(new Blob([serializeAppearance(appearance)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "pi-studio-appearance.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const copyAppearance = async () => {
    try {
      await navigator.clipboard.writeText(serializeAppearance(appearance));
      setStatus(uiText("已复制外观配置"));
    } catch {
      setStatus(uiText("无法写入剪贴板，可以导出外观文件。"));
    }
  };

  const importFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      const incoming = file.size <= 65536 ? parseAppearance(await file.text()) : null;
      if (!incoming) throw new Error("Invalid appearance file");
      loadSnapshot(incoming);
      setStatus(uiText("已导入外观"));
    } catch {
      setStatus(uiText("无法导入，请选择 Pi Studio 导出的外观 JSON 文件。"));
    }
  };

  const updateProfiles = (change: (current: SavedProfile[]) => SavedProfile[] | undefined) => {
    const current = readAppearanceProfiles();
    const next = change(current);
    if (!next) {
      setProfiles(current);
      return false;
    }
    try {
      localStorage.setItem(PROFILES_KEY, JSON.stringify(next));
      setProfiles(next);
      setStatus("");
      return true;
    } catch {
      setStatus(uiText("此浏览器无法保存外观方案。"));
      return false;
    }
  };

  const prose = uiText("### 修复已完成\n\n切换会话时会保留草稿。\n\n- **已修改** `Composer.tsx`\n- 12 项测试全部通过。");
  const uiFamily = UI_FONT_PRESETS.find(preset => preset.id === style.uiFont)?.cssStack;
  const bodyFamily = style.bodyFont === "monospace-ui" ? "var(--font-mono), system-ui, sans-serif"
    : UI_FONT_PRESETS.find(preset => preset.id === style.bodyFont)?.cssStack ?? uiFamily;
  const codeFamily = MONO_FONT_PRESETS.find(preset => preset.id === style.monoFont)?.cssStack;
  const defaultProseSize = appearance.fontSize === "comfortable" ? 17 : 15;
  const defaultLeading = { compact: 1.65, default: 1.8, comfortable: 1.7 }[appearance.fontSize];
  const defaultCodeSize = appearance.fontSize === "comfortable" ? 13 : 12;
  const terminalColors = details.terminalTheme ? TERMINAL_THEMES[details.terminalTheme] : undefined;
  const previewStyle = {
    "--preview-ui": uiFamily,
    "--preview-body": bodyFamily,
    "--font-mono": codeFamily,
    "--preview-ui-size": `${(details.uiSize ?? 13) / 16}rem`,
    "--custom-code-size": details.codeSize === undefined ? undefined : `${details.codeSize / 16}rem`,
    "--preview-code-size": `${(details.codeSize ?? defaultCodeSize) / 16}rem`,
    "--terminal-preview-bg": terminalColors?.background,
    "--terminal-preview-fg": terminalColors?.foreground,
    "--terminal-preview-accent": terminalColors?.accent,
    "--preview-terminal-size": `${(details.terminalSize ?? 13) / 16}rem`,
    "--preview-row-pad": (details.density ?? appearance.fontSize) === "compact" ? "0.25rem"
      : (details.density ?? appearance.fontSize) === "comfortable" ? "0.65rem" : "0.45rem",
    ...(hasCustomColors ? { "--canvas": display.background, "--rail": display.rail, "--surface": display.surface,
      "--ink": display.ink, "--ink-2": display.muted, "--accent": display.accent, "--line": display.border } : {})
  };

  const toggleFxOption = (key: ThemeFxOptionKey, value: boolean) => {
    onChangeAppearance(toggleThemeFxOptionPrefs(appearance, key, value));
  };

  const gallery = <>
    {Object.values(style.colors ?? {}).some(Boolean) &&
      <p class="appearance-hint">{uiText("切换主题会替换自定义颜色。可以先到「方案与备份」保存当前外观。")}</p>}
    <ThemeGallery palette={effectivePalette} scheme={scheme} onChoose={id => {
      const preset = PALETTES.find(item => item.id === id)!;
      if (details.separate && preset.schemes.length === 1) setEditingScheme(preset.schemes[0]);
      onChangeAppearance(selectPalettePrefs(appearance, scheme, id));
    }} />
  </>;
  const mode = <AppearanceRow label="明暗模式"
    description={activeTheme.themeDef.darkOnlyHint ? uiText(activeTheme.themeDef.darkOnlyHint) : schemeDescription}
    control={<Segmented legend="明暗模式" options={schemes}
      value={activeTheme.themeDef.schemes.length === 1 ? activeTheme.effectiveScheme : appearance.theme}
      onChange={theme => onChangeAppearance(selectColorSchemePrefs(appearance, theme, browserDark, macAppearance?.scheme))} />} />;
  const locale = <AppearanceRow label="界面语言" control={<LanguageSelect showLabel={false} />} />;
  const size = details.proseSize ?? defaultProseSize;
  if (general) return <SettingsHome
    onSaveDefaultPermission={onSaveDefaultPermission}
    models={models} navigate={navigate} gallery={gallery} mode={mode} locale={locale}
    size={size} onSize={proseSize => patchDetails({proseSize})}
    motion={<ToggleSwitch ariaLabel={uiText("减少动态效果")}
      checked={details.motion === "reduce"}
      onChange={reduced => patchDetails({motion:reduced ? "reduce" : undefined})} />}
  />;

  return <div class="cfg-panel-inner appearance-settings">
    <div class="settings-tabs" role="group" aria-label={uiText("外观分类")}>
      {([["theme","语言与主题"],["type","字体与阅读"],["input","代码与输入"],["profiles","方案与备份"]] as const)
        .map(([id,title]) => <button type="button" key={id} aria-pressed={tab === id}
          onClick={() => { onTab(id); if (id === "input") setSurface("code"); else if (id !== "profiles") setSurface("chat"); }}>
          {uiText(title)}
        </button>)}
    </div>
    <button type="button" class="settings-text-link preview-toggle" aria-expanded={showPreview}
      aria-controls={previewId} onClick={() => setShowPreview(value => !value)}>
      <MonitorIcon size={15} />{uiText(showPreview ? "收起预览" : "展开实时预览")}
    </button>
    <div class="appearance-layout">
      <div class="appearance-options">
        {tab === "theme" && <>
          <ConfigGroup icon={PaletteIcon} title={uiText("主题与配色")}>
            {mode}
            <AppearanceRow label="分别设置浅色和深色模式" description={uiText("切换明暗模式时同时应用该模式保存的配色与字体。")}
              control={<ToggleSwitch ariaLabel={uiText("分别设置浅色和深色模式")} checked={Boolean(details.separate)} onChange={switchScheme} />} />
            {details.separate ? <AppearanceRow label="正在编辑的模式" control={
              <Segmented legend="正在编辑的模式" options={[["light", "浅色"], ["dark", "深色"]]}
                value={scheme} onChange={setEditingScheme} />} /> : null}
            {gallery}
            {activeTheme.themeDef.fxOptions?.length ? (
              <div class="prism-hero-subtoggles">
                {activeTheme.themeDef.fxOptions.map((opt) => (
                  <div class="prism-subtoggle-item" key={opt.key}>
                    <div class="prism-subtoggle-meta">
                      <strong>{uiText(opt.label)}</strong>
                      <span>{uiText(opt.description)}</span>
                    </div>
                    <ToggleSwitch
                      ariaLabel={uiText(opt.label)}
                      checked={activeTheme.fx[opt.key]}
                      onChange={(value) => toggleFxOption(opt.key, value)}
                    />
                  </div>
                ))}
              </div>
            ) : activeTheme.capabilities.customColors ? (
              <SettingsDisclosure label="自定义颜色" inset>
                {COLOR_FIELDS.map(([name, label]) => <ColorSetting key={name} {...{ name, label }} value={selectedColors[name]}
                  isCustom={Boolean(style.colors?.[name])} onChange={value => setColor(name, value)} />)}
                <p class="appearance-hint">{uiText("文字对比度 {0}:1", contrast.toFixed(1))}
                  {adjusted ? ` · ${uiText("已自动提高文字或强调色的可读性")}` : ""}</p>
              </SettingsDisclosure>
            ) : null}
          </ConfigGroup>
          <ConfigGroup icon={GlobeIcon} title={uiText("语言与区域")}>
            {locale}
          </ConfigGroup>
        </>}
        {tab === "type" && <>
          <ConfigGroup icon={BookOpenIcon} title={uiText("字体与排版")}>
            <AppearanceRow label="界面字体" control={<Choice label="界面字体" value={style.uiFont} options={FONT_OPTIONS}
              onChange={uiFont => patchStyle({ uiFont })} />} />
            <AppearanceRow label="内容字体" control={<Choice label="内容字体" value={style.bodyFont ?? "inherit"}
              options={[["inherit", "与界面字体相同"], ...FONT_OPTIONS]}
              onChange={bodyFont => patchStyle({ bodyFont: bodyFont as UiFontId | "inherit" })} />} />
            <AppearanceRow label="代码与终端等宽字体" control={<Choice<MonoFontId>
              label="代码与终端等宽字体" options={MONO_OPTIONS} value={style.monoFont} onChange={monoFont => patchStyle({ monoFont })} />} />
            <AppearanceRow label="界面密度" control={<Segmented legend="界面密度" options={DENSITY_OPTIONS}
              value={details.density ?? appearance.fontSize} onChange={density => patchDetails({ density })} />} />

            <NumberSetting label="界面字号" value={details.uiSize} fallback={13} min={12} max={24} onChange={uiSize => patchDetails({ uiSize })} />
            <NumberSetting label="内容字号" value={details.proseSize} fallback={defaultProseSize} min={13} max={28}
              onChange={proseSize => patchDetails({ proseSize })} />
            <NumberSetting label="代码字号" value={details.codeSize} fallback={defaultCodeSize} min={11} max={24}
              onChange={codeSize => patchDetails({ codeSize })} />
            <NumberSetting label="终端字号" value={details.terminalSize} fallback={13} min={11} max={24}
              onChange={terminalSize => patchDetails({ terminalSize })} />
            <NumberSetting label="正文行高" value={details.proseLineHeight} fallback={defaultLeading} min={1.4} max={2.2} step={0.01} unit=""
              onChange={proseLineHeight => patchDetails({ proseLineHeight })} />
            <SettingsDisclosure label="字重与连字" inset>
              <AppearanceRow label="界面文字粗细" control={<Segmented legend="界面文字粗细"
                options={[["regular", "常规"], ["medium", "中等"]]} value={details.uiWeight ?? "regular"}
                onChange={value => patchDetails({ uiWeight: value === "medium" ? "medium" : undefined })} />} />
              <AppearanceRow label="代码字体连字" control={<Segmented legend="代码字体连字"
                options={[["default", "默认"], ["on", "启用"], ["off", "停用"]]} value={details.codeLigatures === undefined ? "default" : details.codeLigatures ? "on" : "off"}
                onChange={value => patchDetails({ codeLigatures: value === "default" ? undefined : value === "on" })} />} />
            </SettingsDisclosure>
          </ConfigGroup>

          <ConfigGroup icon={SlidersIcon} title={uiText("阅读与辅助功能")}>
            <AppearanceRow label="对话阅读宽度" control={<Segmented legend="对话阅读宽度"
              options={[["standard", "标准"], ["wide", "宽版"], ["full", "全宽"]]} value={details.width ?? "standard"}
              onChange={width => patchDetails({ width })} />} />
            <AppearanceRow label="工作台 Markdown 宽度" control={<Segmented legend="工作台 Markdown 宽度"
              options={[["fit", "随工作台"], ["reading", "舒适行宽"]]} value={details.previewWidth ?? "fit"}
              onChange={previewWidth => patchDetails({ previewWidth })} />} />
            <AppearanceRow label="减少动态效果" control={<Segmented legend="减少动态效果"
              options={[["system", "跟随系统"], ["reduce", "减少"]]} value={details.motion ?? "system"}
              onChange={value => patchDetails({ motion: value === "reduce" ? "reduce" : undefined })} />} />
            <AppearanceRow label="高对比度" control={<ToggleSwitch ariaLabel={uiText("高对比度")} checked={highContrast}
              onChange={value => patchDetails({ contrast: value ? "high" : undefined })} />} />
            <AppearanceRow label="半透明侧栏" control={<ToggleSwitch ariaLabel={uiText("半透明侧栏")} checked={details.sidebar === "translucent"}
              onChange={value => patchDetails({ sidebar: value ? "translucent" : undefined })} />} />
          </ConfigGroup>
        </>}
        {tab === "input" && <ConfigGroup icon={CodeIcon} title={uiText("代码审查与输入")}>
          <AppearanceRow label="差异标记" control={<Segmented legend="差异标记"
            options={[["both", "颜色与符号"], ["signs", "符号"]]} value={details.diff ?? "both"}
            onChange={value => patchDetails({ diff: value === "signs" ? "signs" : undefined })} />} />
          <AppearanceRow label="终端配色" control={<Segmented legend="终端配色"
            options={[["inherit", "跟随主题"], ["light", "浅色"], ["dark", "深色"]]} value={details.terminalTheme ?? "inherit"}
            onChange={value => patchDetails({ terminalTheme: value === "inherit" ? undefined : value })} />} />
          <AppearanceRow label="手形光标" control={<ToggleSwitch ariaLabel={uiText("手形光标")} checked={Boolean(details.pointer)}
            onChange={pointer => patchDetails({ pointer: pointer || undefined })} />} />
          <AppearanceRow label="中文智能标点" description={uiText("仅在直接输入中文正文时转换常用标点。")}
            control={<ToggleSwitch ariaLabel={uiText("中文智能标点")} checked={Boolean(details.smartPunctuation)}
              onChange={smartPunctuation => patchDetails({ smartPunctuation: smartPunctuation || undefined })} />} />
          <AppearanceRow label="消息输入框拼写检查" control={<Segmented legend="消息输入框拼写检查"
            options={[["browser", "浏览器默认"], ["on", "启用"], ["off", "停用"]]}
            value={details.spellcheck === undefined ? "browser" : details.spellcheck ? "on" : "off"}
            onChange={value => patchDetails({ spellcheck: value === "browser" ? undefined : value === "on" })} />} />
        </ConfigGroup>}
        {tab === "profiles" && <ConfigGroup icon={MonitorIcon} title={uiText("外观方案")} description={uiText("点击开启，再次点击取消。可同时开启多个方案。")} badge={<AppearanceHelp topic="外观方案" />} bare>
          <div class="cfg-toolbar">
            {builtinProfiles.map(({ profile, applied }) => <ProfileButton key={profile.name}
              label={uiText(profile.name)} toggle applied={applied}
              onClick={() => onReplaceAppearance(toggleProfile(appearanceState, profile, scheme))} />)}
          </div>
          <p class="appearance-profile-status" role="status">{scheme === resolved ? profileStatus
            : uiText("{0}（按正在编辑的{1}设置）", profileStatus, uiText(scheme === "light" ? "浅色" : "深色").toLocaleLowerCase(language))}</p>
          <SettingsDisclosure label="我的方案与导入导出">
            <form class="cfg-toolbar" onSubmit={event => {
              event.preventDefault();
              const name = profileName.trim();
              if (!name) return;
              const saved = updateProfiles(current => current.length < PROFILE_LIMIT && !current.some(profile => profile.name === name)
                ? [...current, { name, appearance }] : undefined);
              if (saved) setProfileName("");
            }}>
              <input class="cfg-input" aria-label={uiText("方案名称")} placeholder={uiText("方案名称")} maxLength={40}
                value={profileName} onInput={event => setProfileName(event.currentTarget.value)} />
              <button type="submit" class="btn-secondary" disabled={!profileName.trim() || profiles.length >= PROFILE_LIMIT ||
                profiles.some(profile => profile.name === profileName.trim())}>{uiText("保存当前方案")}</button>
            </form>
            {profiles.length > 0 ? <ul class="appearance-saved-profiles">
              {profiles.map(profile => {
                const applied = isAppearanceProfileApplied(appearance, scheme, profile);
                return <li class="cfg-toolbar" key={profile.name}>
                  <ProfileButton label={profile.name} applied={applied} onClick={() => { if (!applied) loadSnapshot(profile.appearance); }} />
                  <button type="button" class="btn-secondary" aria-label={uiText("删除方案 {0}", profile.name)}
                    onClick={() => updateProfiles(current => current.filter(item => item.name !== profile.name))}>{uiText("删除")}</button>
                </li>;
              })}
            </ul> : null}
            <div class="cfg-toolbar">
              <input type="file" accept=".json,application/json" ref={importRef} hidden onChange={event => void importFile(event.currentTarget)} />
              <button type="button" class="btn-secondary" onClick={() => importRef.current?.click()}>{uiText("导入外观")}</button>
              <button type="button" class="btn-secondary" onClick={exportFile}>{uiText("导出外观")}</button>
              <button type="button" class="btn-secondary" onClick={() => void copyAppearance()}>{uiText("复制外观配置")}</button>
            </div>
          </SettingsDisclosure>
          <div class="cfg-toolbar">
            <button type="button" class="btn-secondary" onClick={() => loadSnapshot(DEFAULT_APPEARANCE)}>{uiText("恢复默认外观")}</button>
            <button type="button" class="btn-secondary" onClick={onUndoAppearance} disabled={!onUndoAppearance}>
              {uiText("撤销外观变更")}</button>
          </div>
          {status ? <p role="status">{status}</p> : null}
        </ConfigGroup>}
      </div>
      <aside class="appearance-side" id={previewId} data-expanded={showPreview || undefined}>
        <ConfigBlock icon={MonitorIcon} title={uiText("实时预览")}
          badge={<AppearanceHelp topic="实时排版与配色预览" />}>
          <div class="cfg-toolbar appearance-preview-toolbar">
            <Segmented legend="预览内容" options={SURFACES} value={surface} onChange={setSurface} />
            <span class="cfg-toolbar">{uiText("窄屏预览")}
              <ToggleSwitch ariaLabel={uiText("窄屏预览")} checked={narrow} onChange={setNarrow} />
            </span>
          </div>
          <span hidden ref={swatchRef} data-swatch={effectivePalette} data-swatch-theme={previewScheme} />
          <div class="cfg-showcase appearance-reading-preview" data-swatch={effectivePalette} data-swatch-theme={previewScheme}
            data-custom-colors={hasCustomColors ? "" : undefined}
            data-narrow={narrow || undefined} data-surface={surface} data-chat-width={details.width ?? "standard"}
            data-document-width={details.previewWidth ?? "fit"} data-markers={details.diff}
            data-ligatures={details.codeLigatures} data-sidebar-surface={details.sidebar}
            data-ui-weight={details.uiWeight} style={previewStyle}>
            <div class="appearance-preview-rail" aria-hidden="true"><b>Pi Studio</b><span>{uiText("会话")}</span><span>{uiText("工作台")}</span></div>
            <div class={surface === "chat" ? "appearance-preview-content chat-prose" : "appearance-preview-content"}>
              {surface === "chat" || surface === "workbench" ? <SafeMarkdown text={prose} /> :
                surface === "code" ? <div class="appearance-preview-diff">
                  <span>src/appearance.ts</span>
                  <pre><span class="is-deleted"><b>−</b> const same = (value) =&gt; value == current;</span>
                    <span class="is-added"><b>+</b> const same = (value) =&gt; value === current;</span>
                    <span>  export default same;</span></pre>
                </div> :
                  <pre class="appearance-preview-terminal"><span>$</span> git status --short{"\n"}<span>M</span> web/src/styles/tokens.css{"\n"}<span>$</span> piw --version</pre>}
            </div>
          </div>
        </ConfigBlock>
        {onUndoAppearance && tab !== "profiles" && <button type="button" class="settings-text-link appearance-undo" onClick={onUndoAppearance}>
          {uiText("撤销外观变更")}
        </button>}
      </aside>
    </div>
  </div>;
}
