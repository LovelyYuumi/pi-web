import { useCallback, useEffect, useState } from "preact/hooks";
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
import { CheckIcon, PlusIcon, RefreshIcon, TrashIcon } from "../Icons";
import { SchemaJsonEditor } from "./SchemaJsonEditor";
import type { ActiveProjectSummary, NotifyFn } from "./types";

interface TuiAdvancedPanelProps {
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  editorMode: "form" | "json";
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
}

function asObj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function TuiAdvancedPanel({
  scope,
  project,
  editorMode,
  onNotify,
  onTrustRequired
}: TuiAdvancedPanelProps) {
  const [subTab, setSubTab] = useState<"tui" | "keybindings" | "themes">("tui");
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

  const loadAll = useCallback(async () => {
    setErrMsg("");
    try {
      const [s, kb, th] = await Promise.all([
        fetchDualScopeSettings(project?.projectId),
        fetchKeybindingsApi(),
        fetchThemesOverview(project?.projectId)
      ]);
      setSettingsData(s);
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

      setKbData(kb);
      const flatKb: Record<string, string> = {};
      for (const a of kb.actions) {
        const cur = kb.bindings[a.id];
        flatKb[a.id] = Array.isArray(cur) ? cur.join(", ") : typeof cur === "string" ? cur : "";
      }
      setKbDraft(flatKb);

      setThemesData(th);
      if (th.themes.length > 0 && !activeTheme) {
        setActiveTheme({ id: th.themes[0]!.id, scope: th.themes[0]!.scope });
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取终端与主题配置失败"));
    }
  }, [project?.projectId, scope, activeTheme]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveTui = async () => {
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

      const res = await saveDualScopeSettings({
        scope,
        projectId: project?.projectId,
        patch
      });
      setSettingsData(res);
      if (res.trustRequired) onTrustRequired?.();
      onNotify(uiText("已保存 Shell 与 TUI 高级参数"), "info");
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存失败"));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveKeybindings = async () => {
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
        // Preserve literal comma keybinding `,` rather than treating it as an empty comma-separated list.
        if (trimmed === ",") {
          out[k] = ",";
          continue;
        }
        const parts = trimmed.split(",").map((s) => s.trim()).filter(Boolean);
        out[k] = parts.length > 1 ? parts : parts[0] || "";
      }
      const res = await saveKeybindingsApi({ bindings: out });
      setKbData(res);
      onNotify(uiText("已通过 Schema 校验并保存 keybindings.json"), "info");
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存快捷键失败"));
    } finally {
      setSaving(false);
    }
  };

  const q = kbSearch.trim().toLowerCase();

  return (
    <div class="cfg-panel-inner">
      <div class="cfg-section-head">
        <div class="cfg-scope-segmented" role="tablist">
          <button
            type="button"
            class={`cfg-scope-seg-btn ${subTab === "tui" ? "is-active" : ""}`}
            onClick={() => setSubTab("tui")}
          >
            {uiText("Shell 与 TUI 参数")}
          </button>
          <button
            type="button"
            class={`cfg-scope-seg-btn ${subTab === "keybindings" ? "is-active" : ""}`}
            onClick={() => setSubTab("keybindings")}
          >
            {uiText("CLI 快捷键 (keybindings.json)")}
          </button>
          <button
            type="button"
            class={`cfg-scope-seg-btn ${subTab === "themes" ? "is-active" : ""}`}
            onClick={() => setSubTab("themes")}
          >
            {uiText("CLI 主题文件 (themes/*.json)")}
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

      {subTab === "tui" ? (
        editorMode === "json" ? (
          <SchemaJsonEditor file="settings" scope={scope} projectId={project?.projectId} onNotify={onNotify} onSaved={loadAll} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            <div class="cfg-grid-2">
              <div class="cfg-field">
                <label class="cfg-field-label">{uiText("Shell 可执行路径 (shellPath)")}</label>
                <input
                  type="text"
                  class="cfg-input is-mono"
                  placeholder={uiText("留空使用系统默认 Shell（或 Windows bash.exe）")}
                  value={shellPath}
                  onInput={(e) => setShellPath(e.currentTarget.value)}
                />
              </div>
              <div class="cfg-field">
                <label class="cfg-field-label">{uiText("Shell 命令前缀 (shellCommandPrefix)")}</label>
                <input
                  type="text"
                  class="cfg-input is-mono"
                  placeholder="source ~/.profile &&"
                  value={shellCommandPrefix}
                  onInput={(e) => setShellCommandPrefix(e.currentTarget.value)}
                />
              </div>
              <div class="cfg-field">
                <label class="cfg-field-label">{uiText("Pi CLI 渲染模式 (tuiMode)")}</label>
                <select class="cfg-select" value={tuiMode} onChange={(e) => setTuiMode(e.currentTarget.value)}>
                  <option value="">{uiText("默认")}</option>
                  <option value="fullscreen">fullscreen</option>
                  <option value="regular">regular</option>
                </select>
              </div>
              <div class="cfg-field">
                <label class="cfg-field-label">{uiText("CLI 默认主题名 (theme)")}</label>
                <input
                  type="text"
                  class="cfg-input is-mono"
                  placeholder="dark / light / custom-name"
                  value={themeSetting}
                  onInput={(e) => setThemeSetting(e.currentTarget.value)}
                />
              </div>
              <div class="cfg-field">
                <label class="cfg-field-label">{uiText("终端内显示图像 (terminal.showImages)")}</label>
                <select class="cfg-select" value={showImages} onChange={(e) => setShowImages(e.currentTarget.value)}>
                  <option value="">{uiText("默认")}</option>
                  <option value="true">{uiText("启用")}</option>
                  <option value="false">{uiText("关闭")}</option>
                </select>
              </div>
              <div class="cfg-field">
                <label class="cfg-field-label">{uiText("收缩时清屏 (terminal.clearOnShrink)")}</label>
                <select class="cfg-select" value={clearOnShrink} onChange={(e) => setClearOnShrink(e.currentTarget.value)}>
                  <option value="">{uiText("默认")}</option>
                  <option value="true">{uiText("启用")}</option>
                  <option value="false">{uiText("关闭")}</option>
                </select>
              </div>
              <div class="cfg-field">
                <label class="cfg-field-label">{uiText("代码块缩进 (markdown.codeBlockIndent)")}</label>
                <input
                  type="text"
                  class="cfg-input is-mono"
                  placeholder="  "
                  value={codeBlockIndent}
                  onInput={(e) => setCodeBlockIndent(e.currentTarget.value)}
                />
              </div>
            </div>

            {settingsData ? (
              <div class="cfg-sticky-bar">
                <span class="cfg-field-hint">{uiText("作用于 {0}", scope === "project" ? project?.name || ".pi/settings.json" : "~/.pi/agent/settings.json")}</span>
                <button type="button" class="btn-primary" disabled={saving} onClick={() => void handleSaveTui()}>
                  <CheckIcon size={13} />
                  <span>{saving ? uiText("保存中…") : uiText("保存 Shell / TUI 参数")}</span>
                </button>
              </div>
            ) : null}
          </div>
        )
      ) : subTab === "keybindings" ? (
        editorMode === "json" ? (
          <SchemaJsonEditor file="keybindings" scope="global" onNotify={onNotify} onSaved={loadAll} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <input
              type="text"
              class="cfg-input"
              placeholder={uiText("搜索动作 ID 或快捷键（如 app.interrupt / ctrl+c）…")}
              value={kbSearch}
              onInput={(e) => setKbSearch(e.currentTarget.value)}
            />
            <div class="cfg-list">
              {(kbData?.actions || [])
                .filter((a) => !q || a.id.toLowerCase().includes(q) || a.description.toLowerCase().includes(q))
                .map((action) => (
                  <div key={action.id} class="cfg-list-row">
                    <div class="cfg-list-row-main">
                      <div class="cfg-list-row-title">
                        <code>{action.id}</code>
                        {action.defaultKeys ? (
                          <span class="mini-tag">
                            {uiText("默认：")}
                            {action.defaultKeys.join(", ")}
                          </span>
                        ) : null}
                      </div>
                      {action.description ? <div class="cfg-list-row-sub">{action.description}</div> : null}
                    </div>
                    <input
                      type="text"
                      class="cfg-input is-mono"
                      style={{ width: "220px", flexShrink: 0 }}
                      placeholder={action.defaultKeys?.join(", ") || "ctrl+k"}
                      value={kbDraft[action.id] || ""}
                      onInput={(e) => setKbDraft((prev) => ({ ...prev, [action.id]: e.currentTarget.value }))}
                    />
                  </div>
                ))}
            </div>
            <div class="cfg-sticky-bar">
              <span class="cfg-field-hint">{uiText("多个按键用英文逗号分隔；留空即使用 Pi 默认按键。")}</span>
              <button type="button" class="btn-primary" disabled={saving} onClick={() => void handleSaveKeybindings()}>
                <CheckIcon size={13} />
                <span>{saving ? uiText("保存中…") : uiText("保存快捷键")}</span>
              </button>
            </div>
          </div>
        )
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          <form
            class="modal-input-row"
            onSubmit={(e) => {
              e.preventDefault();
              const clean = newThemeName.trim().replace(/\.json$/i, "");
              if (!/^[A-Za-z0-9_-]{1,64}$/.test(clean)) {
                setErrMsg(uiText("主题名称仅允许字母、数字、_ 和 -"));
                return;
              }
              setActiveTheme({ id: clean, scope });
              setNewThemeName("");
            }}
          >
            <div class="modal-field-box" style={{ flex: 1 }}>
              <input
                type="text"
                class="clean-input modal-text-input mono"
                placeholder={uiText("输入新主题名以新建或打开编辑（如 jade-custom）…")}
                value={newThemeName}
                onInput={(e) => setNewThemeName(e.currentTarget.value)}
              />
            </div>
            <button type="submit" class="btn-primary">
              <PlusIcon size={13} />
              <span>{uiText("打开 / 新建主题")}</span>
            </button>
          </form>

          {themesData && themesData.themes.length > 0 ? (
            <div class="dir-quick-roots">
              {themesData.themes.map((th) => (
                <div key={`${th.scope}:${th.id}`} class="enabled-order-chip">
                  <button
                    type="button"
                    class="clean-input"
                    style={{
                      cursor: "pointer",
                      fontWeight: activeTheme?.id === th.id && activeTheme.scope === th.scope ? 700 : 500
                    }}
                    onClick={() => setActiveTheme({ id: th.id, scope: th.scope })}
                  >
                    {th.name} ({th.scope})
                  </button>
                  <button
                    type="button"
                    class="tree-action-btn"
                    onClick={async () => {
                      const next = await deleteThemeApi({
                        scope: th.scope,
                        projectId: project?.projectId,
                        name: th.id
                      });
                      setThemesData(next);
                      if (activeTheme?.id === th.id && activeTheme.scope === th.scope) {
                        setActiveTheme(next.themes[0] ? { id: next.themes[0].id, scope: next.themes[0].scope } : null);
                      }
                    }}
                    aria-label={uiText("删除主题 {0}", th.id)}
                  >
                    <TrashIcon size={12} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {activeTheme ? (
            <SchemaJsonEditor
              key={`${activeTheme.scope}:${activeTheme.id}`}
              file="theme"
              scope={activeTheme.scope}
              projectId={project?.projectId}
              themeName={activeTheme.id}
              onNotify={onNotify}
              onSaved={() => void loadAll()}
            />
          ) : (
            <div class="wb-empty-note">{uiText("暂未选择主题；在上方输入名称即可按 Pi theme.schema.json 创建新主题。")}</div>
          )}
        </div>
      )}
    </div>
  );
}
