import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ConfigScope, DualScopeSettingsPayload, KeybindingsPayload, ThemesOverviewPayload } from "@shared/types";
import {
  deleteThemeApi,
  fetchDualScopeSettings,
  fetchKeybindingsApi,
  fetchThemesOverview,
  saveDualScopeSettings,
  saveKeybindingsApi
} from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { TerminalIcon, CloseIcon, PaletteIcon, PlusIcon, RefreshIcon, SearchIcon, TrashIcon, UndoIcon } from "../Icons";
import { SchemaJsonEditor } from "./SchemaJsonEditor";
import { ConfigEmptyState, ConfigGroup, PageAutoSaveStatus, SettingRow, TriStateControl } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";
import { useAutoSave, type AutoSaveContext } from "./useAutoSave";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

const TUI_WATCH_RESOURCES = ["settings", "keybindings", "themes"] as const;

interface TuiAdvancedPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  editorMode: "form" | "json";
  subTab?: "tui" | "keybindings" | "themes";
  onSubTabChange?: (tab: "tui" | "keybindings" | "themes") => void;
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
}

function asObj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function TuiAdvancedPanel({
  active = true,
  configRevision = 0,
  lastConfigResource,
  scope,
  project,
  editorMode,
  subTab: controlledSubTab,
  onSubTabChange,
  onNotify,
  onTrustRequired
}: TuiAdvancedPanelProps) {
  const [internalSubTab, setInternalSubTab] = useState<"tui" | "keybindings" | "themes">("tui");
  const subTab = controlledSubTab ?? internalSubTab;
  const setSubTab = (next: "tui" | "keybindings" | "themes") => {
    if (onSubTabChange) onSubTabChange(next);
    else setInternalSubTab(next);
  };
  const [settingsData, setSettingsData] = useState<DualScopeSettingsPayload | null>(null);
  const [shellPath, setShellPath] = useState("");
  const [shellCommandPrefix, setShellCommandPrefix] = useState("");
  const [tuiMode, setTuiMode] = useState("");
  const [themeSetting, setThemeSetting] = useState("");
  const [clearOnShrink, setClearOnShrink] = useState("");
  const [showImages, setShowImages] = useState("");
  const [codeBlockIndent, setCodeBlockIndent] = useState("");

  const [kbData, setKbData] = useState<KeybindingsPayload | null>(null);
  const [kbDraft, setKbDraft] = useState<Record<string, string>>({});
  const [kbSearch, setKbSearch] = useState("");

  const [themesData, setThemesData] = useState<ThemesOverviewPayload | null>(null);
  const [activeTheme, setActiveTheme] = useState<{ id: string; scope: ConfigScope } | null>(null);
  const [newThemeName, setNewThemeName] = useState("");

  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const syncTuiFromSettings = useCallback(
    (s: DualScopeSettingsPayload) => {
      const src = scope === "project" ? s.project : s.global;
      const term = asObj(src.terminal);
      const md = asObj(src.markdown);
      setShellPath(typeof src.shellPath === "string" ? src.shellPath : "");
      setShellCommandPrefix(typeof src.shellCommandPrefix === "string" ? src.shellCommandPrefix : "");
      setTuiMode(typeof src.tuiMode === "string" ? src.tuiMode : "");
      setThemeSetting(typeof src.theme === "string" ? src.theme : "");
      setClearOnShrink(typeof term.clearOnShrink === "boolean" ? String(term.clearOnShrink) : "");
      setShowImages(typeof term.showImages === "boolean" ? String(term.showImages) : "");
      setCodeBlockIndent(typeof md.codeBlockIndent === "string" ? md.codeBlockIndent : "");
    },
    [scope]
  );

  const syncKbFromPayload = useCallback((kb: KeybindingsPayload) => {
    const flatKb: Record<string, string> = {};
    for (const a of kb.actions) {
      const cur = kb.bindings[a.id];
      flatKb[a.id] = Array.isArray(cur) ? cur.join(", ") : typeof cur === "string" ? cur : "";
    }
    setKbDraft(flatKb);
  }, []);

  const loadAll = useCallback(async (resource?: string) => {
    setErrMsg("");
    const all = !resource || resource === "all";
    try {
      await Promise.all([
        all || resource === "settings" ? fetchDualScopeSettings(project?.projectId).then(setSettingsData) : undefined,
        all || resource === "keybindings" ? fetchKeybindingsApi().then((data) => {
          setKbData(data);
          syncKbFromPayload(data);
        }) : undefined,
        all || resource === "themes" ? fetchThemesOverview(project?.projectId).then((data) => {
          setThemesData(data);
          setActiveTheme((prev) => prev ?? (data.themes.length > 0 ? { id: data.themes[0]!.id, scope: data.themes[0]!.scope } : null));
        }) : undefined
      ]);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取终端与主题配置失败"));
    }
  }, [project?.projectId, syncKbFromPayload]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Keep TUI form synced with active scope without re-fetching keybindings/wiping kbDraft
  useEffect(() => {
    if (settingsData) syncTuiFromSettings(settingsData);
  }, [settingsData, syncTuiFromSettings]);

  const tuiDirtyCount = useMemo(() => {
    if (!settingsData) return 0;
    const src = scope === "project" ? settingsData.project : settingsData.global;
    const term = asObj(src.terminal);
    const md = asObj(src.markdown);
    let count = 0;
    if ((typeof src.shellPath === "string" ? src.shellPath : "") !== shellPath.trim()) count++;
    if ((typeof src.shellCommandPrefix === "string" ? src.shellCommandPrefix : "") !== shellCommandPrefix.trim()) count++;
    if ((typeof src.tuiMode === "string" ? src.tuiMode : "") !== tuiMode.trim()) count++;
    if ((typeof src.theme === "string" ? src.theme : "") !== themeSetting.trim()) count++;
    if ((typeof term.showImages === "boolean" ? String(term.showImages) : "") !== showImages) count++;
    if ((typeof term.clearOnShrink === "boolean" ? String(term.clearOnShrink) : "") !== clearOnShrink) count++;
    if ((typeof md.codeBlockIndent === "string" ? md.codeBlockIndent : "") !== codeBlockIndent) count++;
    return count;
  }, [settingsData, scope, shellPath, shellCommandPrefix, tuiMode, themeSetting, showImages, clearOnShrink, codeBlockIndent]);

  const kbDirtyCount = useMemo(() => {
    if (!kbData) return 0;
    let count = 0;
    for (const a of kbData.actions) {
      const cur = kbData.bindings[a.id];
      const orig = Array.isArray(cur) ? cur.join(", ") : typeof cur === "string" ? cur : "";
      if ((kbDraft[a.id] ?? "").trim() !== orig.trim()) count++;
    }
    return count;
  }, [kbData, kbDraft]);

  const isOwnTuiSaveRecentRef = useRef<() => boolean>(() => false);
  const isOwnKbSaveRecentRef = useRef<() => boolean>(() => false);

  const tuiDraftKey = useMemo(
    () =>
      JSON.stringify([
        scope,
        shellPath.trim(),
        shellCommandPrefix.trim(),
        tuiMode.trim(),
        themeSetting.trim(),
        showImages,
        clearOnShrink,
        codeBlockIndent
      ]),
    [scope, shellPath, shellCommandPrefix, tuiMode, themeSetting, showImages, clearOnShrink, codeBlockIndent]
  );

  const kbDraftKey = useMemo(() => JSON.stringify(kbDraft), [kbDraft]);

  const { hasExternalUpdate, dismissExternalUpdate, acceptExternalUpdate } = useConfigAutoRefresh({
    active: active && (editorMode !== "json" || subTab === "themes"),
    configRevision,
    lastConfigResource,
    watchResources: TUI_WATCH_RESOURCES,
    isDirty: tuiDirtyCount > 0 || kbDirtyCount > 0,
    suppressEcho: () => isOwnTuiSaveRecentRef.current() || isOwnKbSaveRecentRef.current(),
    onReload: loadAll
  });

  const handleSaveTui = async (ctx?: AutoSaveContext) => {
    setSaving(true);
    setErrMsg("");
    try {
      const prevDoc = (scope === "project" ? settingsData?.project : settingsData?.global) ?? {};
      const boolOrNull = (v: string) => (v === "true" ? true : v === "false" ? false : null);
      const strOrNull = (v: string) => (v.trim() === "" ? null : v.trim());
      const patch: Record<string, unknown> = {};
      const setScalar = (k: string, nextVal: unknown) => {
        if (nextVal === null) {
          if (Object.hasOwn(prevDoc, k)) patch[k] = null;
        } else if (prevDoc[k] !== nextVal) {
          patch[k] = nextVal;
        }
      };
      setScalar("shellPath", strOrNull(shellPath));
      setScalar("shellCommandPrefix", strOrNull(shellCommandPrefix));
      setScalar("tuiMode", strOrNull(tuiMode));
      setScalar("theme", strOrNull(themeSetting));

      const prevTerm = asObj(prevDoc.terminal);
      const termDiff: Record<string, unknown> = {};
      for (const [k, nextVal] of [
        ["clearOnShrink", boolOrNull(clearOnShrink)],
        ["showImages", boolOrNull(showImages)]
      ] as const) {
        if (nextVal === null) {
          if (Object.hasOwn(prevTerm, k)) termDiff[k] = null;
        } else if (prevTerm[k] !== nextVal) {
          termDiff[k] = nextVal;
        }
      }
      if (Object.keys(termDiff).length > 0) patch.terminal = termDiff;

      const prevMd = asObj(prevDoc.markdown);
      const indentNext = codeBlockIndent === "" ? null : codeBlockIndent;
      if (indentNext === null) {
        if (Object.hasOwn(prevMd, "codeBlockIndent")) patch.markdown = { codeBlockIndent: null };
      } else if (prevMd.codeBlockIndent !== indentNext) {
        patch.markdown = { codeBlockIndent: indentNext };
      }

      if (Object.keys(patch).length === 0) return false;

      const res = await saveDualScopeSettings({
        scope,
        projectId: project?.projectId,
        patch
      });
      setSettingsData(res);
      if (!ctx || ctx.isLatest()) {
        syncTuiFromSettings(res);
      }
      if (res.trustRequired) onTrustRequired?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存失败"));
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveKeybindings = async (ctx?: AutoSaveContext) => {
    setSaving(true);
    setErrMsg("");
    try {
      const out: Record<string, string | string[]> = {};
      for (const [k, raw] of Object.entries(kbDraft)) {
        const trimmed = raw.trim();
        if (!trimmed) {
          out[k] = "";
          continue;
        }
        if (trimmed === ",") {
          out[k] = ",";
          continue;
        }
        const parts = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
        out[k] = parts.length > 1 ? parts : parts[0] || "";
      }
      const res = await saveKeybindingsApi({ bindings: out });
      setKbData(res);
      if (!ctx || ctx.isLatest()) {
        syncKbFromPayload(res);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存快捷键失败"));
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const tuiAutoSave = useAutoSave({
    enabled: Boolean(settingsData) && !hasExternalUpdate && editorMode !== "json",
    active: active && subTab === "tui" && editorMode !== "json",
    dirty: tuiDirtyCount > 0,
    draftKey: tuiDraftKey,
    debounceMs: 600,
    onSave: handleSaveTui
  });
  isOwnTuiSaveRecentRef.current = tuiAutoSave.isOwnSaveRecent;

  const kbAutoSave = useAutoSave({
    enabled: Boolean(kbData) && !hasExternalUpdate && editorMode !== "json",
    active: active && subTab === "keybindings" && editorMode !== "json",
    dirty: kbDirtyCount > 0,
    draftKey: kbDraftKey,
    debounceMs: 650,
    onSave: handleSaveKeybindings
  });
  isOwnKbSaveRecentRef.current = kbAutoSave.isOwnSaveRecent;

  const q = kbSearch.trim().toLowerCase();
  const filteredKbActions = useMemo(
    () => (kbData?.actions || []).filter((a) => !q || a.id.toLowerCase().includes(q) || a.description.toLowerCase().includes(q)),
    [kbData, q]
  );
  const customKbCount = useMemo(
    () => Object.values(kbDraft).filter((v) => v.trim().length > 0).length,
    [kbDraft]
  );
  const defaultBoolLabel = scope === "project" ? uiText("继承全局") : uiText("默认");

  const handleOpenOrCreateTheme = (e: Event) => {
    e.preventDefault();
    const clean = newThemeName.trim().replace(/\.json$/i, "");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(clean)) {
      setErrMsg(uiText("主题名称仅允许字母、数字、_ 和 -"));
      return;
    }
    setErrMsg("");
    setActiveTheme({ id: clean, scope });
    setNewThemeName("");
  };

  return (
    <div class="cfg-panel-inner">
      <div class="cfg-subtabs-bar">
        <div class="cfg-subtabs" role="tablist" aria-label={uiText("终端、快捷键与主题")}>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "tui"}
            class={`cfg-subtab-btn ${subTab === "tui" ? "is-active" : ""}`}
            onClick={() => setSubTab("tui")}
          >
            <span>{uiText("Shell 与 TUI 参数")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "keybindings"}
            class={`cfg-subtab-btn ${subTab === "keybindings" ? "is-active" : ""}`}
            onClick={() => setSubTab("keybindings")}
          >
            <span>{uiText("CLI 快捷键")}</span>
            <code class="cfg-subtab-code">keybindings.json</code>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "themes"}
            class={`cfg-subtab-btn ${subTab === "themes" ? "is-active" : ""}`}
            onClick={() => setSubTab("themes")}
          >
            <span>{uiText("CLI 主题文件")}</span>
            <code class="cfg-subtab-code">themes/*.json</code>
          </button>
        </div>
        <button type="button" class="btn-secondary" onClick={() => void loadAll()}>
          <RefreshIcon size={13} />
          <span>{uiText("刷新")}</span>
        </button>
      </div>

      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <ExternalUpdateBanner
        visible={hasExternalUpdate}
        onReload={acceptExternalUpdate}
        onDismiss={dismissExternalUpdate}
      />

      {subTab === "tui" ? (
        editorMode === "json" ? (
          <SchemaJsonEditor
            file="settings"
            scope={scope}
            projectId={project?.projectId}
            active={active && subTab === "tui" && editorMode === "json"}
            configRevision={configRevision}
            lastConfigResource={lastConfigResource}
            onNotify={onNotify}
            onSaved={loadAll}
          />
        ) : (
          <div class="cfg-panel-stack">
            <ConfigGroup icon={TerminalIcon}
              title={uiText("Shell 运行环境")}
              description={uiText("指定 Pi 执行 bash 工具时使用的 Shell 路径与初始化前缀命令。")}
            >
              <SettingRow
                label={uiText("Shell 可执行路径")}
                keyName="shellPath"
                description={uiText("留空使用系统默认 Shell（或 Windows bash.exe）")}
                control={
                  <input
                    type="text"
                    class="cfg-input is-mono"
                    placeholder="/bin/zsh"
                    value={shellPath}
                    onInput={(e) => setShellPath(e.currentTarget.value)}
                  />
                }
              />
              <SettingRow
                label={uiText("Shell 命令前缀")}
                keyName="shellCommandPrefix"
                description={uiText("每次执行命令前自动注入的环境准备前缀。")}
                control={
                  <input
                    type="text"
                    class="cfg-input is-mono"
                    placeholder="source ~/.profile &&"
                    value={shellCommandPrefix}
                    onInput={(e) => setShellCommandPrefix(e.currentTarget.value)}
                  />
                }
              />
            </ConfigGroup>

            <ConfigGroup icon={PaletteIcon}
              title={uiText("终端渲染与外观")}
              description={uiText("控制 Pi CLI 交互终端的渲染模式、主题与 Markdown 缩进。")}
            >
              <SettingRow
                label={uiText("Pi CLI 渲染模式")}
                keyName="tuiMode"
                control={
                  <div class="cfg-tristate" role="radiogroup" aria-label={uiText("Pi CLI 渲染模式")}>
                    {([
                      ["", defaultBoolLabel],
                      ["fullscreen", "fullscreen"],
                      ["regular", "regular"]
                    ] as const).map(([val, label]) => (
                      <button
                        key={val || "default"}
                        type="button"
                        role="radio"
                        aria-checked={tuiMode === val}
                        class={`cfg-tristate-btn ${tuiMode === val ? "is-active" : ""}`}
                        onClick={() => setTuiMode(val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                }
              />
              <SettingRow
                label={uiText("CLI 默认主题名")}
                keyName="theme"
                control={
                  <input
                    type="text"
                    class="cfg-input is-mono"
                    placeholder="dark / light / custom"
                    value={themeSetting}
                    onInput={(e) => setThemeSetting(e.currentTarget.value)}
                  />
                }
              />
              <SettingRow
                label={uiText("终端内显示图像")}
                keyName="terminal.showImages"
                control={
                  <TriStateControl
                    value={showImages}
                    defaultLabel={defaultBoolLabel}
                    ariaLabel={uiText("终端内显示图像")}
                    onChange={setShowImages}
                  />
                }
              />
              <SettingRow
                label={uiText("收缩时清屏")}
                keyName="terminal.clearOnShrink"
                control={
                  <TriStateControl
                    value={clearOnShrink}
                    defaultLabel={defaultBoolLabel}
                    ariaLabel={uiText("收缩时清屏")}
                    onChange={setClearOnShrink}
                  />
                }
              />
              <SettingRow
                label={uiText("代码块缩进")}
                keyName="markdown.codeBlockIndent"
                control={
                  <input
                    type="text"
                    class="cfg-input is-mono"
                    placeholder={uiText("默认 2 个空格")}
                    value={codeBlockIndent}
                    onInput={(e) => setCodeBlockIndent(e.currentTarget.value)}
                  />
                }
              />
            </ConfigGroup>

            <PageAutoSaveStatus
              active={active}
              status={tuiAutoSave.status}
              scopeText={scope === "project" ? project?.name || ".pi/settings.json" : "~/.pi/agent/settings.json"}
              errorMessage={tuiAutoSave.errorMessage}
              onRetry={tuiAutoSave.retryNow}
              onReset={() => {
                if (settingsData) syncTuiFromSettings(settingsData);
                setErrMsg("");
                tuiAutoSave.clearError();
              }}
            />
          </div>
        )
      ) : subTab === "keybindings" ? (
        editorMode === "json" ? (
          <SchemaJsonEditor
            file="keybindings"
            scope="global"
            active={active && subTab === "keybindings" && editorMode === "json"}
            configRevision={configRevision}
            lastConfigResource={lastConfigResource}
            onNotify={onNotify}
            onSaved={loadAll}
          />
        ) : (
          <div class="cfg-panel-stack">
            <div class="cfg-toolbar">
              <div class="cfg-search-bar">
                <SearchIcon size={14} />
                <input
                  type="text"
                  placeholder={uiText("搜索动作 ID 或快捷键（如 app.interrupt / ctrl+c）…")}
                  value={kbSearch}
                  onInput={(e) => setKbSearch(e.currentTarget.value)}
                />
                {kbSearch ? (
                  <button
                    type="button"
                    class="cfg-search-clear"
                    aria-label={uiText("清空搜索")}
                    onClick={() => setKbSearch("")}
                  >
                    <CloseIcon size={12} />
                  </button>
                ) : null}
              </div>
              <span class="cfg-nav-badge">{uiText("{0} 项匹配 · {1} 项已覆写", filteredKbActions.length, customKbCount)}</span>
              <span class="cfg-field-hint">{uiText("多个按键用英文逗号分隔；留空即使用 Pi 默认按键。")}</span>
            </div>

            {filteredKbActions.length === 0 ? (
              <div class="cfg-empty-inline">
                <span class="cfg-empty-inline-main">{uiText("未找到匹配的快捷键动作。")}</span>
                {kbSearch ? (
                  <button type="button" class="btn-ghost-sm" onClick={() => setKbSearch("")}>
                    {uiText("清空搜索")}
                  </button>
                ) : null}
              </div>
            ) : (
              <div class="cfg-inset-list">
                {filteredKbActions.map((action) => {
                  const hasOverride = (kbDraft[action.id] || "").trim().length > 0;
                  return (
                    <div key={action.id} class="cfg-setting-row">
                      <div class="cfg-setting-info">
                        <div class="cfg-setting-label-line">
                          <code class="cfg-key-chip">{action.id}</code>
                          {action.defaultKeys ? (
                            <span class="mini-tag">
                              {uiText("默认：")}
                              {action.defaultKeys.join(", ")}
                            </span>
                          ) : null}
                        </div>
                        {action.description ? <p class="cfg-setting-desc">{action.description}</p> : null}
                      </div>
                      <div class="cfg-setting-control">
                        <input
                          type="text"
                          class="cfg-input is-mono"
                          placeholder={action.defaultKeys?.join(", ") || "ctrl+k"}
                          value={kbDraft[action.id] || ""}
                          onInput={(e) => setKbDraft((prev) => ({ ...prev, [action.id]: e.currentTarget.value }))}
                        />
                        {hasOverride ? (
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={() => setKbDraft((prev) => ({ ...prev, [action.id]: "" }))}
                            data-tooltip={uiText("清空并恢复 Pi 默认按键")}
                          >
                            <UndoIcon size={12} />
                            <span>{uiText("重置")}</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <PageAutoSaveStatus
              active={active}
              status={kbAutoSave.status}
              scopeText="keybindings.json"
              errorMessage={kbAutoSave.errorMessage}
              onRetry={kbAutoSave.retryNow}
              onReset={() => {
                if (kbData) syncKbFromPayload(kbData);
                setErrMsg("");
                kbAutoSave.clearError();
              }}
            />
          </div>
        )
      ) : (
        <div class="cfg-panel-stack">
          {!activeTheme && (!themesData || themesData.themes.length === 0) ? (
            <ConfigEmptyState
              icon={<PaletteIcon size={20} />}
              title={uiText("创建自定义 Pi CLI 终端主题")}
              description={uiText("按 Pi theme.schema.json 定制交互终端的边框、强调色与代码高亮；支持全局与项目级 themes/*.json。")}
            >
              <form
                class="cfg-toolbar"
                style={{ width: "100%", maxWidth: "480px" }}
                onSubmit={handleOpenOrCreateTheme}
              >
                <input
                  type="text"
                  class="cfg-input is-mono"
                  style={{ flex: "1 1 220px" }}
                  placeholder={uiText("输入新主题名（如 jade-custom）…")}
                  value={newThemeName}
                  onInput={(e) => setNewThemeName(e.currentTarget.value)}
                />
                <button type="submit" class="btn-primary">
                  <PlusIcon size={13} />
                  <span>{uiText("新建主题")}</span>
                </button>
              </form>
            </ConfigEmptyState>
          ) : (
            <div class="cfg-split-pane">
              <div class="cfg-master-pane">
                <div class="cfg-master-head">
                  <form class="cfg-toolbar" style={{ gap: "6px" }} onSubmit={handleOpenOrCreateTheme}>
                    <label class="cfg-master-search" style={{ flex: "1 1 140px" }}>
                      <PlusIcon size={13} />
                      <input
                        type="text"
                        class="mono"
                        placeholder={uiText("新主题名（如 jade-custom）")}
                        value={newThemeName}
                        onInput={(e) => setNewThemeName(e.currentTarget.value)}
                      />
                    </label>
                    <button type="submit" class="btn-primary btn-xs">
                      {uiText("新建")}
                    </button>
                  </form>
                </div>

                <div class="cfg-master-list">
                  {(!themesData || themesData.themes.length === 0) ? (
                    <div class="cfg-master-empty">{uiText("尚未保存到磁盘的自定义主题。")}</div>
                  ) : (
                    themesData.themes.map((th) => {
                      const isSel = activeTheme?.id === th.id && activeTheme.scope === th.scope;
                      return (
                        <div key={`${th.scope}:${th.id}`} class={`cfg-list-item-btn ${isSel ? "is-selected" : ""}`}>
                          <button
                            type="button"
                            class="clean-input"
                            style={{ flex: "1 1 auto", minWidth: 0, textAlign: "left", cursor: "pointer" }}
                            onClick={() => setActiveTheme({ id: th.id, scope: th.scope })}
                          >
                            <div class="cfg-list-row-main">
                              <div class="cfg-list-row-title">
                                <span>{th.name}</span>
                                <span class={`cfg-origin-pill ${th.scope === "project" ? "is-project" : ""}`}>
                                  {th.scope === "project" ? uiText("项目") : uiText("全局")}
                                </span>
                              </div>
                            </div>
                          </button>
                          <button
                            type="button"
                            class="btn-ghost-sm danger"
                            onClick={async () => {
                              setErrMsg("");
                              try {
                                const next = await deleteThemeApi({
                                  scope: th.scope,
                                  projectId: project?.projectId,
                                  name: th.id
                                });
                                setThemesData(next);
                                if (isSel) {
                                  setActiveTheme(next.themes[0] ? { id: next.themes[0].id, scope: next.themes[0].scope } : null);
                                }
                              } catch (err) {
                                setErrMsg(err instanceof Error ? err.message : uiText("删除主题失败"));
                              }
                            }}
                            aria-label={uiText("删除主题 {0}", th.id)}
                          >
                            <TrashIcon size={12} />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <div class="cfg-detail-pane">
                <div class="cfg-detail-body">
                  {activeTheme ? (
                    <SchemaJsonEditor
                      key={`${activeTheme.scope}:${activeTheme.id}`}
                      file="theme"
                      scope={activeTheme.scope}
                      projectId={project?.projectId}
                      themeName={activeTheme.id}
                      active={active && subTab === "themes"}
                      configRevision={configRevision}
                      lastConfigResource={lastConfigResource}
                      onNotify={onNotify}
                      onSaved={() => void loadAll()}
                    />
                  ) : (
                    <div class="wb-empty-note">{uiText("在左侧选择一个主题，或输入新主题名按 Pi theme.schema.json 创建。")}</div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
