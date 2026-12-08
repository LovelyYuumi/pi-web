import type { ComponentChildren } from "preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  type AppearanceDetails, type AppearancePrefs, type AppearanceStyle, type MonoFontId, type ThemeColors, type UiFontId,
  changeAppearanceStyle, contrastRatio, DEFAULT_APPEARANCE, FONT_SIZE_PRESETS, MONO_FONT_PRESETS, PALETTES, parseAppearance,
  resolveAppearanceStyle, resolveColorScheme, resolveCustomColors, serializeAppearance, TERMINAL_THEMES, UI_FONT_PRESETS
} from "../../lib/appearance";
import { applyAppearanceProfile, BUILTIN_PROFILES, PROFILE_LIMIT, PROFILES_KEY, readAppearanceProfiles, type SavedProfile } from "../../lib/appearance-profiles";
import { uiText, useLanguage } from "../../lib/i18n";
import { SafeMarkdown } from "../../lib/markdown";
import { BookOpenIcon, CheckIcon, CodeIcon, GlobeIcon, MonitorIcon, PaletteIcon, SlidersIcon } from "../Icons";
import { LanguageSelect } from "../LanguageSelect";
import { Select } from "../Select";
import { ConfigBlock, ConfigGroup, SettingOptions, SettingRow, ToggleSwitch } from "./SettingControls";
import "../../styles/appearance.css";

interface AppearancePanelProps {
  appearance: AppearancePrefs;
  osDark: boolean;
  onChangeAppearance: (patch: Partial<AppearancePrefs>) => void;
  onReplaceAppearance: (next: AppearancePrefs) => void;
  onUndoAppearance?: () => void;
}

type SelectOption<T extends string> = readonly [T, string];
const SCHEMES = [["system", "跟随系统"], ["light", "浅色"], ["dark", "深色"]] as const;
const FONT_OPTIONS = UI_FONT_PRESETS.map(preset => [preset.id, preset.label] as const);
const MONO_OPTIONS = MONO_FONT_PRESETS.map(preset => [preset.id, preset.label] as const);
const DENSITY_OPTIONS = FONT_SIZE_PRESETS.map(preset => [preset.id, preset.label] as const);
const SURFACES = [["chat", "对话"], ["workbench", "文档预览"], ["code", "代码审查"], ["terminal", "终端"]] as const;
type Surface = typeof SURFACES[number][0];
const COLOR_FIELDS = [["accent", "强调色"], ["background", "背景"], ["foreground", "主要文字"]] as const;
const DEFAULT_SWATCH = { background: "#ffffff", foreground: "#121820", accent: "#0f6e64" };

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
  label: string; value?: number; fallback: number; min: number; max: number; step?: number; unit?: string;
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
  return <SettingRow label={uiText(label)} control={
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
  name: keyof ThemeColors; label: string; value: string; isCustom: boolean; onChange: (value?: string) => void;
}) {
  return <SettingRow label={uiText(label)} control={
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

export function AppearancePanel({ appearance, osDark, onChangeAppearance, onReplaceAppearance, onUndoAppearance }: AppearancePanelProps) {
  const language = useLanguage();
  const [editingScheme, setEditingScheme] = useState<"light" | "dark">();
  const [surface, setSurface] = useState<Surface>("chat");
  const [narrow, setNarrow] = useState(false);
  const [stock, setStock] = useState(DEFAULT_SWATCH);
  const [status, setStatus] = useState("");
  const [profiles, setProfiles] = useState(readAppearanceProfiles);
  const [profileName, setProfileName] = useState("");
  const swatchRef = useRef<HTMLSpanElement>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const details = appearance.details ?? {};
  const resolved = resolveColorScheme(appearance.theme, osDark);
  const scheme = details.separate ? editingScheme ?? resolved : resolved;
  const style = resolveAppearanceStyle(appearance, scheme);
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
  }, [scheme, style.palette, appearance, osDark]);

  const selectedColors = { ...stock, ...style.colors };
  const highContrast = details.contrast === "high";
  const hasCustomColors = Boolean(highContrast || Object.values(style.colors ?? {}).some(Boolean));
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
      onReplaceAppearance(incoming);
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

  const prose = language === "zh-CN"
    ? "### 更新记录\n\n这段正文会跟随你的主题和字号设置。\n\n- **阅读** 调整内容字号和行高。\n- **代码** 用 `--accent` 查看行内代码样式。\n\n> 增大正文后，菜单可以保持原来的字号。"
    : "### Update notes\n\nThis text follows your theme and type settings.\n\n- **Reading** Adjust content size and line height.\n- **Code** See how inline code such as `--accent` looks.\n\n> Increase reading size without enlarging menus.";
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

  return <div class="cfg-panel-inner appearance-settings">
    <ConfigBlock icon={MonitorIcon} title={uiText("实时排版与配色预览")}>
      <div class="cfg-toolbar appearance-preview-toolbar">
        <Segmented legend="预览内容" options={SURFACES} value={surface} onChange={setSurface} />
        <span class="cfg-toolbar">{uiText("窄屏预览")}
          <ToggleSwitch ariaLabel={uiText("窄屏预览")} checked={narrow} onChange={setNarrow} />
        </span>
      </div>
      <span hidden ref={swatchRef} data-swatch={style.palette} data-swatch-theme={scheme} />
      <div class="cfg-showcase appearance-reading-preview" data-swatch={style.palette} data-swatch-theme={scheme}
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
              <pre><span class="is-deleted"><b>−</b> const layout = "fixed";</span>
                <span class="is-added"><b>+</b> const layout = "fluid";</span>
                <span>  export default layout;</span></pre>
            </div> :
              <pre class="appearance-preview-terminal"><span>$</span> git status --short{"\n"}<span>M</span> web/src/styles/tokens.css{"\n"}<span>$</span> piw --version</pre>}
        </div>
      </div>
    </ConfigBlock>

    <ConfigGroup icon={PaletteIcon} title={uiText("主题与配色")}>
      <SettingRow label={uiText("明暗模式")} control={<Segmented legend="明暗模式" options={SCHEMES}
        value={appearance.theme} onChange={theme => onChangeAppearance({ theme })} />} />
      <SettingRow label={uiText("分别设置浅色和深色模式")} description={uiText("切换系统外观时同时应用该模式保存的配色与字体。")}
        control={<ToggleSwitch ariaLabel={uiText("分别设置浅色和深色模式")} checked={Boolean(details.separate)} onChange={switchScheme} />} />
      {details.separate ? <SettingRow label={uiText("正在编辑的模式")} control={
        <Segmented legend="正在编辑的模式" options={[["light", "浅色"], ["dark", "深色"]]}
          value={scheme} onChange={setEditingScheme} />} /> : null}
      <fieldset class="palette-grid appearance-palette-group">
        <legend class="sr-only">{uiText("色彩主题")}</legend>
        {PALETTES.map(preset => <label class="palette-choice" data-swatch={preset.id} data-swatch-theme={scheme} key={preset.id}>
          <input type="radio" name="studio-palette" checked={style.palette === preset.id}
            onChange={() => patchStyle({ palette: preset.id, colors: undefined })} />
          <span class="palette-sample" aria-hidden="true"><span class="sample-rail" /><span class="sample-lines"><i /><i /><i /></span></span>
          <span class="palette-caption">{uiText(preset.label)}{style.palette === preset.id ? <CheckIcon size={14} /> : null}</span>
        </label>)}
      </fieldset>
      <SettingsDisclosure label="自定义颜色" inset>
        {COLOR_FIELDS.map(([name, label]) => <ColorSetting key={name} {...{ name, label }} value={selectedColors[name]}
          isCustom={Boolean(style.colors?.[name])} onChange={value => setColor(name, value)} />)}
        <p class="appearance-hint">{uiText("文字对比度 {0}:1", contrast.toFixed(1))}
          {adjusted ? ` · ${uiText("已自动提高文字或强调色的可读性")}` : ""}</p>
      </SettingsDisclosure>
    </ConfigGroup>

    <ConfigGroup icon={BookOpenIcon} title={uiText("字体与排版")}>
      <SettingRow label={uiText("界面字体")} control={<Choice label="界面字体" value={style.uiFont} options={FONT_OPTIONS}
        onChange={uiFont => patchStyle({ uiFont })} />} />
      <SettingRow label={uiText("内容字体")} control={<Choice label="内容字体" value={style.bodyFont ?? "inherit"}
        options={[["inherit", "与界面字体相同"], ...FONT_OPTIONS]}
        onChange={bodyFont => patchStyle({ bodyFont: bodyFont as UiFontId | "inherit" })} />} />
      <SettingRow label={uiText("代码与终端等宽字体")} control={<Choice<MonoFontId>
        label="代码与终端等宽字体" options={MONO_OPTIONS} value={style.monoFont} onChange={monoFont => patchStyle({ monoFont })} />} />
      <SettingRow label={uiText("界面密度")} control={<Segmented legend="界面密度" options={DENSITY_OPTIONS}
        value={details.density ?? appearance.fontSize} onChange={density => patchDetails({ density })} />} />
      <SettingsDisclosure label="精调字号与行高" inset>
        <NumberSetting label="界面字号" value={details.uiSize} fallback={13} min={12} max={24} onChange={uiSize => patchDetails({ uiSize })} />
        <NumberSetting label="内容字号" value={details.proseSize} fallback={defaultProseSize} min={13} max={28}
          onChange={proseSize => patchDetails({ proseSize })} />
        <NumberSetting label="代码字号" value={details.codeSize} fallback={defaultCodeSize} min={11} max={24}
          onChange={codeSize => patchDetails({ codeSize })} />
        <NumberSetting label="终端字号" value={details.terminalSize} fallback={13} min={11} max={24}
          onChange={terminalSize => patchDetails({ terminalSize })} />
        <NumberSetting label="正文行高" value={details.proseLineHeight} fallback={defaultLeading} min={1.4} max={2.2} step={0.01} unit=""
          onChange={proseLineHeight => patchDetails({ proseLineHeight })} />
        <SettingRow label={uiText("界面文字粗细")} control={<Segmented legend="界面文字粗细"
          options={[["regular", "常规"], ["medium", "中等"]]} value={details.uiWeight ?? "regular"}
          onChange={value => patchDetails({ uiWeight: value === "medium" ? "medium" : undefined })} />} />
        <SettingRow label={uiText("代码字体连字")} control={<Segmented legend="代码字体连字"
          options={[["default", "默认"], ["on", "启用"], ["off", "停用"]]} value={details.codeLigatures === undefined ? "default" : details.codeLigatures ? "on" : "off"}
          onChange={value => patchDetails({ codeLigatures: value === "default" ? undefined : value === "on" })} />} />
      </SettingsDisclosure>
    </ConfigGroup>

    <ConfigGroup icon={SlidersIcon} title={uiText("阅读与辅助功能")}>
      <SettingRow label={uiText("对话阅读宽度")} control={<Segmented legend="对话阅读宽度"
        options={[["standard", "标准"], ["wide", "宽版"], ["full", "全宽"]]} value={details.width ?? "standard"}
        onChange={width => patchDetails({ width })} />} />
      <SettingRow label={uiText("工作台 Markdown 宽度")} control={<Segmented legend="工作台 Markdown 宽度"
        options={[["fit", "随工作台"], ["reading", "舒适行宽"]]} value={details.previewWidth ?? "fit"}
        onChange={previewWidth => patchDetails({ previewWidth })} />} />
      <SettingRow label={uiText("减少动态效果")} control={<Segmented legend="减少动态效果"
        options={[["system", "跟随系统"], ["reduce", "减少"]]} value={details.motion ?? "system"}
        onChange={value => patchDetails({ motion: value === "reduce" ? "reduce" : undefined })} />} />
      <SettingRow label={uiText("高对比度")} control={<ToggleSwitch ariaLabel={uiText("高对比度")} checked={highContrast}
        onChange={value => patchDetails({ contrast: value ? "high" : undefined })} />} />
      <SettingRow label={uiText("半透明侧栏")} control={<ToggleSwitch ariaLabel={uiText("半透明侧栏")} checked={details.sidebar === "translucent"}
        onChange={value => patchDetails({ sidebar: value ? "translucent" : undefined })} />} />
    </ConfigGroup>

    <ConfigGroup icon={CodeIcon} title={uiText("代码审查与输入")}>
      <SettingRow label={uiText("差异标记")} control={<Segmented legend="差异标记"
        options={[["both", "颜色与符号"], ["signs", "符号"]]} value={details.diff ?? "both"}
        onChange={value => patchDetails({ diff: value === "signs" ? "signs" : undefined })} />} />
      <SettingRow label={uiText("终端配色")} control={<Segmented legend="终端配色"
        options={[["inherit", "跟随主题"], ["light", "浅色"], ["dark", "深色"]]} value={details.terminalTheme ?? "inherit"}
        onChange={value => patchDetails({ terminalTheme: value === "inherit" ? undefined : value })} />} />
      <SettingRow label={uiText("手形光标")} control={<ToggleSwitch ariaLabel={uiText("手形光标")} checked={Boolean(details.pointer)}
        onChange={pointer => patchDetails({ pointer: pointer || undefined })} />} />
      <SettingRow label={uiText("中文智能标点")} description={uiText("仅在直接输入中文正文时转换常用标点。")}
        control={<ToggleSwitch ariaLabel={uiText("中文智能标点")} checked={Boolean(details.smartPunctuation)}
          onChange={smartPunctuation => patchDetails({ smartPunctuation: smartPunctuation || undefined })} />} />
      <SettingRow label={uiText("消息输入框拼写检查")} control={<Segmented legend="消息输入框拼写检查"
        options={[["browser", "浏览器默认"], ["on", "启用"], ["off", "停用"]]}
        value={details.spellcheck === undefined ? "browser" : details.spellcheck ? "on" : "off"}
        onChange={value => patchDetails({ spellcheck: value === "browser" ? undefined : value === "on" })} />} />
    </ConfigGroup>

    <ConfigGroup icon={MonitorIcon} title={uiText("外观方案")} bare>
      <div class="cfg-toolbar">
        {BUILTIN_PROFILES.map(preset => <button type="button" class="btn-secondary" key={preset.name}
          onClick={() => onReplaceAppearance(applyAppearanceProfile(appearance, scheme, preset))}>{uiText(preset.name)}</button>)}
      </div>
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
          {profiles.map(profile => <li class="cfg-toolbar" key={profile.name}>
            <button type="button" class="btn-secondary" onClick={() => onReplaceAppearance(profile.appearance)}>{profile.name}</button>
            <button type="button" class="btn-secondary" aria-label={uiText("删除方案 {0}", profile.name)}
              onClick={() => updateProfiles(current => current.filter(item => item.name !== profile.name))}>{uiText("删除")}</button>
          </li>)}
        </ul> : null}
        <div class="cfg-toolbar">
          <input type="file" accept=".json,application/json" ref={importRef} hidden onChange={event => void importFile(event.currentTarget)} />
          <button type="button" class="btn-secondary" onClick={() => importRef.current?.click()}>{uiText("导入外观")}</button>
          <button type="button" class="btn-secondary" onClick={exportFile}>{uiText("导出外观")}</button>
          <button type="button" class="btn-secondary" onClick={() => void copyAppearance()}>{uiText("复制外观配置")}</button>
        </div>
      </SettingsDisclosure>
      <div class="cfg-toolbar">
        <button type="button" class="btn-secondary" onClick={() => onReplaceAppearance(DEFAULT_APPEARANCE)}>{uiText("恢复默认外观")}</button>
        {onUndoAppearance ? <button type="button" class="btn-secondary" onClick={onUndoAppearance}>
          {uiText("撤销外观变更")}</button> : null}
      </div>
      {status ? <p role="status">{status}</p> : null}
    </ConfigGroup>
    <ConfigGroup icon={GlobeIcon} title={uiText("语言与区域")}>
      <SettingRow label={uiText("界面语言")} control={<LanguageSelect showLabel={false} />} />
    </ConfigGroup>
  </div>;
}
