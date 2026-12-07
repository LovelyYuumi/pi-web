import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ConfigScope, RawConfigPayload } from "@shared/types";

type SchemaValidationIssue = RawConfigPayload["errors"][number];
import { fetchRawConfig, saveRawConfig } from "../../lib/config-api";
import { ApiError } from "../../lib/api";
import { uiText } from "../../lib/i18n";
import { RefreshIcon, ShieldIcon, WarningIcon } from "../Icons";
import { PageSaveActions } from "./SettingControls";
import type { NotifyFn } from "./types";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

interface SchemaJsonEditorProps {
  file: "settings" | "mcp" | "models" | "keybindings" | "theme";
  scope: ConfigScope;
  projectId?: string | null;
  themeName?: string;
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onNotify: NotifyFn;
}

export function SchemaJsonEditor({
  file,
  scope,
  projectId,
  themeName,
  active = true,
  configRevision = 0,
  lastConfigResource,
  onSaved,
  onDirtyChange,
  onNotify
}: SchemaJsonEditorProps) {
  const [payload, setPayload] = useState<RawConfigPayload | null>(null);
  const [text, setText] = useState("{}");
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<SchemaValidationIssue[]>([]);
  const [warnings, setWarnings] = useState<SchemaValidationIssue[]>([]);
  const [errorMsg, setErrorMsg] = useState("");
  useLayoutEffect(() => onDirtyChange?.(dirty), [dirty]);
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    if (file === "theme" && !themeName) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMsg("");
    setPayload(null);
    setErrors([]);
    setWarnings([]);
    setDirty(false);
    try {
      const res = await fetchRawConfig({ file, scope, projectId, themeName });
      if (seq !== loadSeqRef.current) return;
      setPayload(res);
      setText(res.rawText);
      setErrors(res.errors || []);
      setWarnings(res.warnings || []);
      setDirty(false);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setText("{}");
      setErrorMsg(err instanceof Error ? err.message : uiText("读取配置文件失败"));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [file, scope, projectId, themeName]);

  useEffect(() => {
    void load();
  }, [load]);

  const watchResources = useMemo(() => [file === "theme" ? "themes" : file], [file]);
  const autoRefresh = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources,
    isDirty: dirty,
    onReload: load
  });

  const handleSave = async (allowWarnings = false) => {
    if (!payload || saving) return;
    setSaving(true);
    setErrorMsg("");
    try {
      // Pre-validate JSON syntax locally before submitting.
      try {
        JSON.parse(text);
      } catch (syntaxErr) {
        setErrorMsg(uiText("JSON 语法错误：{0}", syntaxErr instanceof Error ? syntaxErr.message : String(syntaxErr)));
        setSaving(false);
        return;
      }

      const res = await saveRawConfig({
        file,
        scope,
        projectId,
        themeName,
        rawText: text,
        expectedRevision: payload.revision,
        allowWarnings
      });
      setErrors(res.errors || []);
      setWarnings(res.warnings || []);
      if (res.saved) {
        setPayload(res);
        setText(res.rawText);
        setDirty(false);
        onNotify(
          res.trustRequired
            ? uiText("已保存项目配置（需在「项目信任」中批准后才会加载）")
            : uiText("已通过 Schema 校验并写入 {0}", res.path),
          res.trustRequired ? "warning" : "saved"
        );
        onSaved?.();
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiError && err.status === 409
        ? uiText("配置文件已在磁盘上更新。请复制草稿，重新读取后合并更改。")
        : err instanceof Error ? err.message : uiText("保存失败"));
    } finally {
      setSaving(false);
    }
  };

  const formatJson = () => {
    try {
      const parsed = JSON.parse(text);
      const formatted = `${JSON.stringify(parsed, null, 2)}\n`;
      setText(formatted);
      setDirty(formatted !== payload?.rawText);
      setErrorMsg("");
    } catch (err) {
      setErrorMsg(uiText("无法格式化：JSON 语法有误 ({0})", err instanceof Error ? err.message : String(err)));
    }
  };

  return (
    <div class="cfg-panel-inner">
      <ExternalUpdateBanner
        visible={autoRefresh.hasExternalUpdate}
        onReload={autoRefresh.acceptExternalUpdate}
        onDismiss={autoRefresh.dismissExternalUpdate}
      />
      <div class="cfg-banner">
        <div class="cfg-banner-content">
          <div style={{ fontWeight: 600 }}>
            {uiText("文件路径：")}
            <code>{payload?.path || `${file}.json`}</code>
          </div>
          <div class="cfg-field-hint">
            {payload
              ? uiText(
                  "Schema 来源：{0} (v{1}){2}",
                  payload.schemaSource === "pi-install" ? uiText("已安装的 Pi CLI") : uiText("内置 1.8.0 基线"),
                  payload.schemaVersion,
                  payload.connectedPiVersion ? uiText(" · 当前 Pi v{0}", payload.connectedPiVersion) : ""
                )
              : uiText("正在加载 Schema 信息…")}
            {" · "}
            {dirty ? uiText("有未保存的 JSON 修改") : payload?.exists ? uiText("与磁盘文件同步") : uiText("文件尚未创建，保存后将自动生成")}
          </div>
          {payload?.redacted ? (
            <div class="cfg-field-hint" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
              <ShieldIcon size={13} />
              <span>{uiText("含敏感凭据字段已脱敏为 __PI_STUDIO_REDACTED__；保持占位符不变即可保留磁盘原密文。")}</span>
            </div>
          ) : null}
        </div>
        <div class="cfg-banner-actions">
          <button type="button" class="btn-secondary" onClick={formatJson} disabled={loading || saving}>
            {uiText("格式化")}
          </button>
          <button type="button" class="btn-secondary" onClick={() => void load()} disabled={loading || saving}>
            <RefreshIcon size={13} />
            <span>{uiText("重新读取")}</span>
          </button>
        </div>
      </div>

      {errorMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errorMsg}</span>
        </div>
      ) : null}

      {errors.length > 0 ? (
        <div class="cfg-banner is-danger" role="alert">
          <div class="cfg-banner-content">
            <strong>{uiText("Schema 校验未通过 ({0} 项错误)：", errors.length)}</strong>
            <ul style={{ margin: "4px 0 0", paddingLeft: "18px" }}>
              {errors.map((e, i) => (
                <li key={i}>
                  <code>{e.path || "(root)"}</code>: {e.message}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {warnings.length > 0 ? (
        <div class="cfg-banner is-warn" role="status">
          <div class="cfg-banner-content">
            <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 600 }}>
              <WarningIcon size={14} />
              <span>{uiText("Schema 兼容警告 ({0} 项)：", warnings.length)}</span>
            </div>
            <ul style={{ margin: "4px 0 0", paddingLeft: "18px" }}>
              {warnings.map((w, i) => (
                <li key={i}>
                  <code>{w.path || "(root)"}</code>: {w.message}
                </li>
              ))}
            </ul>
          </div>
          {errors.length === 0 ? (
            <div class="cfg-banner-actions">
              <button
                type="button"
                class="btn-primary"
                disabled={saving || loading || !payload}
                onClick={() => void handleSave(true)}
              >
                {uiText("忽略警告并强制写入")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <textarea
        class="cfg-code-editor"
        spellcheck={false}
        readOnly={saving || loading || !payload}
        value={text}
        aria-label={uiText("配置文件 JSON 源码编辑器")}
        aria-invalid={errors.length > 0 ? "true" : "false"}
        onInput={(e) => {
          setText(e.currentTarget.value);
          setDirty(e.currentTarget.value !== payload?.rawText);
        }}
      />

      <PageSaveActions active={active}
        dirtyCount={dirty ? 1 : 0}
        scopeText={payload?.path || `${file}.json`}
        saving={saving || loading}
        saveLabel={uiText("校验并保存")}
        onReset={() => {
          if (payload) {
            setText(payload.rawText);
            setDirty(false);
            setErrors([]);
            setWarnings([]);
            setErrorMsg("");
          }
        }}
        onSave={() => void handleSave(false)}
      />
    </div>
  );
}
