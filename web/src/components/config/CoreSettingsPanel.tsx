import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ConfigOrigin, ConfigScope, DualScopeSettingsPayload } from "@shared/types";
import { fetchDualScopeSettings, saveDualScopeSettings } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { ArchiveIcon, CodeIcon, CompressIcon, GlobeIcon, RefreshIcon, UndoIcon } from "../Icons";
import { Select } from "../Select";
import { SchemaJsonEditor } from "./SchemaJsonEditor";
import { ConfigGroup, PageAutoSaveStatus, PathCopyChip, SettingRow, TriStateControl } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";
import { useAutoSave, type AutoSaveContext } from "./useAutoSave";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

const CORE_SETTINGS_WATCH_RESOURCES = ["settings"] as const;

interface CoreSettingsPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  editorMode: "form" | "json";
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
  onConfigChanged?: () => void;
}

const DEFAULT_TOOL_OPTIONS = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;

function originLabel(origin: ConfigOrigin | undefined): string {
  if (origin === "project") return uiText("项目覆写");
  if (origin === "global") return uiText("来自全局");
  return uiText("Pi 默认");
}

function asObj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

type EditorTarget = Pick<CoreSettingsPanelProps, "scope" | "project" | "editorMode">;

export function CoreSettingsPanel(props: CoreSettingsPanelProps) {
  const retained = useRef(new Map<string, EditorTarget>());
  const { project, scope, editorMode } = props;
  const target = { project, scope, editorMode };
  const scopeOwner = scope === "global" ? null : (project?.projectId ?? null);
  const key = JSON.stringify([scopeOwner, scope, editorMode]);
  // Keep only editors with pending input when switching file, scope or representation.
  const editors = new Map(retained.current).set(key, target);
  return <>{[...editors].map(([id, entry]) => {
    const active = id === key && props.active !== false;
    const dirtyChanged = (dirty: boolean) => {
      if (dirty) retained.current.set(id, entry);
      else retained.current.delete(id);
    };
    return <div key={id} hidden={id !== key}>
      {entry.editorMode === "json" ? (
        <SchemaJsonEditor file="settings" scope={entry.scope} projectId={entry.project?.projectId}
          active={active} configRevision={props.configRevision} lastConfigResource={props.lastConfigResource}
          onNotify={props.onNotify} onSaved={props.onConfigChanged} onDirtyChange={dirtyChanged} />
      ) : <CoreSettingsForm {...props} {...entry} active={active} onDirtyChange={dirtyChanged} />}
    </div>;
  })}</>;
}

function CoreSettingsForm({
  active = true,
  configRevision = 0,
  lastConfigResource,
  scope,
  project,
  onDirtyChange,
  onNotify,
  onTrustRequired,
  onConfigChanged
}: CoreSettingsPanelProps & { onDirtyChange: (dirty: boolean) => void }) {
  const fieldIdPrefix = useId();
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  const loadSeqRef = useRef(0);
  const dirtyRef = useRef(false);
  const isOwnSaveRecentRef = useRef<() => boolean>(() => false);

  const [data, setData] = useState<DualScopeSettingsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  // Structured fields representing scoped target (global or project override)
  const [defaultTools, setDefaultTools] = useState<string[] | null>(null);
  const [codemodeMode, setCodemodeMode] = useState<string>("");
  const [codemodeInlineBudget, setCodemodeInlineBudget] = useState<string>("");
  const [compactionEnabled, setCompactionEnabled] = useState<string>("");
  const [compactionReserve, setCompactionReserve] = useState("");
  const [compactionKeepRecent, setCompactionKeepRecent] = useState("");
  const [branchSummaryReserve, setBranchSummaryReserve] = useState("");
  const [retryEnabled, setRetryEnabled] = useState<string>("");
  const [retryMaxRetries, setRetryMaxRetries] = useState("");
  const [retryBaseDelayMs, setRetryBaseDelayMs] = useState("");
  const [retryMaxDelayMs, setRetryMaxDelayMs] = useState("");
  const [transport, setTransport] = useState("");
  const [httpProxy, setHttpProxy] = useState("");
  const [streamingBehavior, setStreamingBehavior] = useState("");
  const [steeringMode, setSteeringMode] = useState("");
  const [followUpMode, setFollowUpMode] = useState("");
  const [bashTimeout, setBashTimeout] = useState("");
  const [requestTimeoutMs, setRequestTimeoutMs] = useState("");
  const [cacheWarming, setCacheWarming] = useState<string>("");
  const [autoResizeImages, setAutoResizeImages] = useState<string>("");
  const [hideThinkingBlock, setHideThinkingBlock] = useState<string>("");
  const [sessionDir, setSessionDir] = useState("");

  const syncFromPayload = useCallback(
    (payload: DualScopeSettingsPayload) => {
      const src = scope === "project" ? payload.project : payload.global;
      const cm = asObj(src.codemode);
      const comp = asObj(src.compaction);
      const bs = asObj(src.branchSummary);
      const rt = asObj(src.retry);
      const imgs = asObj(src.images);

      setDefaultTools(Array.isArray(src.defaultTools) ? src.defaultTools.map(String) : null);
      setCodemodeMode(cm.mode === "on" || cm.mode === "only" ? cm.mode : "");
      setCodemodeInlineBudget(typeof cm.inlineBudget === "number" ? String(cm.inlineBudget) : "");
      setCompactionEnabled(typeof comp.enabled === "boolean" ? String(comp.enabled) : "");
      setCompactionReserve(typeof comp.reserveTokens === "number" ? String(comp.reserveTokens) : "");
      setCompactionKeepRecent(typeof comp.keepRecentTokens === "number" ? String(comp.keepRecentTokens) : "");
      setBranchSummaryReserve(typeof bs.reserveTokens === "number" ? String(bs.reserveTokens) : "");
      setRetryEnabled(typeof rt.enabled === "boolean" ? String(rt.enabled) : "");
      setRetryMaxRetries(typeof rt.maxRetries === "number" ? String(rt.maxRetries) : "");
      setRetryBaseDelayMs(typeof rt.baseDelayMs === "number" ? String(rt.baseDelayMs) : "");
      setRetryMaxDelayMs(typeof rt.maxDelayMs === "number" ? String(rt.maxDelayMs) : "");
      setTransport(typeof src.transport === "string" ? src.transport : "");
      setHttpProxy(typeof src.httpProxy === "string" ? src.httpProxy : "");
      setStreamingBehavior(typeof src.streamingBehavior === "string" ? src.streamingBehavior : "");
      setSteeringMode(typeof src.steeringMode === "string" ? src.steeringMode : "");
      setFollowUpMode(typeof src.followUpMode === "string" ? src.followUpMode : "");
      setBashTimeout(typeof src.bashTimeout === "number" ? String(src.bashTimeout) : "");
      setRequestTimeoutMs(typeof src.requestTimeoutMs === "number" ? String(src.requestTimeoutMs) : "");
      setCacheWarming(typeof payload.global.cacheWarming === "string" ? payload.global.cacheWarming : "");
      setAutoResizeImages(typeof imgs.autoResize === "boolean" ? String(imgs.autoResize) : "");
      setHideThinkingBlock(typeof src.hideThinkingBlock === "boolean" ? String(src.hideThinkingBlock) : "");
      setSessionDir(typeof payload.global.sessionDir === "string" ? payload.global.sessionDir : "");
    },
    [scope]
  );

  const effectiveProjectId = scope === "global" ? undefined : project?.projectId;

  const load = useCallback(async (force = false) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchDualScopeSettings(effectiveProjectId);
      if (seq !== loadSeqRef.current) return;
      if (!force && dirtyRef.current) return;
      setData(res);
      syncFromPayload(res);
    } catch (err) {
      if (seq === loadSeqRef.current) {
        setErrMsg(err instanceof Error ? err.message : uiText("读取 Pi 设置失败"));
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [effectiveProjectId, syncFromPayload]);

  useEffect(() => {
    void load();
  }, [load]);


  const dirtyCount = useMemo(() => {
    if (!data) return 0;
    const src = scope === "project" ? data.project : data.global;
    const cm = asObj(src.codemode);
    const comp = asObj(src.compaction);
    const bs = asObj(src.branchSummary);
    const rt = asObj(src.retry);
    const imgs = asObj(src.images);
    let count = 0;
    const origTools = Array.isArray(src.defaultTools) ? src.defaultTools.map(String) : null;
    if (JSON.stringify(defaultTools) !== JSON.stringify(origTools)) count++;
    if ((cm.mode === "on" || cm.mode === "only" ? cm.mode : "") !== codemodeMode) count++;
    if ((typeof cm.inlineBudget === "number" ? String(cm.inlineBudget) : "") !== codemodeInlineBudget.trim()) count++;
    if ((typeof comp.enabled === "boolean" ? String(comp.enabled) : "") !== compactionEnabled) count++;
    if ((typeof comp.reserveTokens === "number" ? String(comp.reserveTokens) : "") !== compactionReserve.trim()) count++;
    if ((typeof comp.keepRecentTokens === "number" ? String(comp.keepRecentTokens) : "") !== compactionKeepRecent.trim()) count++;
    if ((typeof bs.reserveTokens === "number" ? String(bs.reserveTokens) : "") !== branchSummaryReserve.trim()) count++;
    if ((typeof rt.enabled === "boolean" ? String(rt.enabled) : "") !== retryEnabled) count++;
    if ((typeof rt.maxRetries === "number" ? String(rt.maxRetries) : "") !== retryMaxRetries.trim()) count++;
    if ((typeof rt.baseDelayMs === "number" ? String(rt.baseDelayMs) : "") !== retryBaseDelayMs.trim()) count++;
    if ((typeof rt.maxDelayMs === "number" ? String(rt.maxDelayMs) : "") !== retryMaxDelayMs.trim()) count++;
    if ((typeof src.transport === "string" ? src.transport : "") !== transport.trim()) count++;
    if ((typeof src.httpProxy === "string" ? src.httpProxy : "") !== httpProxy.trim()) count++;
    if ((typeof src.streamingBehavior === "string" ? src.streamingBehavior : "") !== streamingBehavior.trim()) count++;
    if ((typeof src.steeringMode === "string" ? src.steeringMode : "") !== steeringMode.trim()) count++;
    if ((typeof src.followUpMode === "string" ? src.followUpMode : "") !== followUpMode.trim()) count++;
    if ((typeof src.bashTimeout === "number" ? String(src.bashTimeout) : "") !== bashTimeout.trim()) count++;
    if ((typeof src.requestTimeoutMs === "number" ? String(src.requestTimeoutMs) : "") !== requestTimeoutMs.trim()) count++;
    if ((typeof imgs.autoResize === "boolean" ? String(imgs.autoResize) : "") !== autoResizeImages) count++;
    if ((typeof src.hideThinkingBlock === "boolean" ? String(src.hideThinkingBlock) : "") !== hideThinkingBlock) count++;
    if (scope === "global") {
      if ((typeof data.global.cacheWarming === "string" ? data.global.cacheWarming : "") !== cacheWarming.trim()) count++;
      if ((typeof data.global.sessionDir === "string" ? data.global.sessionDir : "") !== sessionDir.trim()) count++;
    }
    return count;
  }, [
    data, scope, defaultTools, codemodeMode, codemodeInlineBudget, compactionEnabled, compactionReserve, compactionKeepRecent,
    branchSummaryReserve, retryEnabled, retryMaxRetries, retryBaseDelayMs, retryMaxDelayMs, transport, httpProxy,
    streamingBehavior, steeringMode, followUpMode, bashTimeout, requestTimeoutMs, autoResizeImages, hideThinkingBlock,
    cacheWarming, sessionDir
  ]);

  const coreDraftKey = useMemo(
    () =>
      JSON.stringify([
        scope,
        defaultTools,
        codemodeMode,
        codemodeInlineBudget.trim(),
        compactionEnabled,
        compactionReserve.trim(),
        compactionKeepRecent.trim(),
        branchSummaryReserve.trim(),
        retryEnabled,
        retryMaxRetries.trim(),
        retryBaseDelayMs.trim(),
        retryMaxDelayMs.trim(),
        transport.trim(),
        httpProxy.trim(),
        streamingBehavior.trim(),
        steeringMode.trim(),
        followUpMode.trim(),
        bashTimeout.trim(),
        requestTimeoutMs.trim(),
        autoResizeImages,
        hideThinkingBlock,
        cacheWarming.trim(),
        sessionDir.trim()
      ]),
    [
      scope, defaultTools, codemodeMode, codemodeInlineBudget, compactionEnabled, compactionReserve, compactionKeepRecent,
      branchSummaryReserve, retryEnabled, retryMaxRetries, retryBaseDelayMs, retryMaxDelayMs, transport, httpProxy,
      streamingBehavior, steeringMode, followUpMode, bashTimeout, requestTimeoutMs, autoResizeImages, hideThinkingBlock,
      cacheWarming, sessionDir
    ]
  );

  dirtyRef.current = dirtyCount > 0;
  useLayoutEffect(() => onDirtyChangeRef.current(dirtyCount > 0), [dirtyCount]);

  const { hasExternalUpdate, dismissExternalUpdate, acceptExternalUpdate } = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: CORE_SETTINGS_WATCH_RESOURCES,
    isDirty: dirtyCount > 0,
    suppressEcho: () => isOwnSaveRecentRef.current(),
    onReload: () => load(true)
  });

  const resetProjectField = async (key: string) => {
    if (scope !== "project" || !project) return;
    setSaving(true);
    try {
      const res = await saveDualScopeSettings({
        scope: "project",
        projectId: project.projectId,
        patch: {},
        resetKeys: [key]
      });
      setData(res);
      syncFromPayload(res);
      onNotify(uiText("已恢复 {0} 为全局继承值", key), "info");
      onConfigChanged?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("重置失败"));
    } finally {
      setSaving(false);
    }
  };

  const renderOriginBadge = (key: string) => {
    const origin = data?.sourceMap[key];
    const hasProjectOverride = scope === "project" && data && Object.hasOwn(data.project, key);
    return (
      <span class="cfg-field-meta">
        <span class={`cfg-origin-pill ${origin === "project" ? "is-project" : origin === "global" ? "is-global" : ""}`}>
          {originLabel(origin)}
        </span>
        {hasProjectOverride ? (
          <button
            type="button"
            class="btn-ghost-sm"
            disabled={saving}
            onClick={() => void resetProjectField(key)}
            data-tooltip={uiText("清除项目级覆写并继承全局设置")}
          >
            <UndoIcon size={12} />
            <span>{uiText("恢复继承")}</span>
          </button>
        ) : null}
      </span>
    );
  };

  const handleSave = async (ctx?: AutoSaveContext) => {
    if (scope === "project" && !project) return false;
    const numericStrings = [
      compactionReserve,
      compactionKeepRecent,
      branchSummaryReserve,
      retryMaxRetries,
      retryBaseDelayMs,
      retryMaxDelayMs,
      bashTimeout,
      requestTimeoutMs
    ];
    for (const s of numericStrings) {
      if (s.trim() !== "" && !Number.isFinite(Number(s))) return false;
    }
    setSaving(true);
    setErrMsg("");
    try {
      const prevDoc = (scope === "project" ? data?.project : data?.global) ?? {};
      const patch: Record<string, unknown> = {};
      const numOrNull = (s: string) => (s.trim() === "" ? null : Number(s));
      const boolOrNull = (s: string) => (s === "true" ? true : s === "false" ? false : null);
      const strOrNull = (s: string) => (s.trim() === "" ? null : s.trim());

      const setObjDiff = (topKey: string, nextObj: Record<string, unknown>) => {
        const prevObj = asObj(prevDoc[topKey]);
        const diff: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(nextObj)) {
          const had = Object.hasOwn(prevObj, k);
          if (v === null) {
            if (had) diff[k] = null;
          } else if (prevObj[k] !== v) {
            diff[k] = v;
          }
        }
        if (Object.keys(diff).length > 0) patch[topKey] = diff;
      };

      const setScalarDiff = (key: string, nextVal: unknown) => {
        const had = Object.hasOwn(prevDoc, key);
        if (nextVal === null) {
          if (had) patch[key] = null;
        } else if (prevDoc[key] !== nextVal) {
          patch[key] = nextVal;
        }
      };

      if (defaultTools !== null && JSON.stringify(defaultTools) !== JSON.stringify(prevDoc.defaultTools)) patch.defaultTools = defaultTools;
      setObjDiff("codemode", {
        mode: strOrNull(codemodeMode),
        inlineBudget: numOrNull(codemodeInlineBudget)
      });
      setObjDiff("compaction", {
        enabled: boolOrNull(compactionEnabled),
        reserveTokens: numOrNull(compactionReserve),
        keepRecentTokens: numOrNull(compactionKeepRecent)
      });
      setObjDiff("branchSummary", { reserveTokens: numOrNull(branchSummaryReserve) });
      setObjDiff("retry", {
        enabled: boolOrNull(retryEnabled),
        maxRetries: numOrNull(retryMaxRetries),
        baseDelayMs: numOrNull(retryBaseDelayMs),
        maxDelayMs: numOrNull(retryMaxDelayMs)
      });
      setScalarDiff("transport", strOrNull(transport));
      setScalarDiff("httpProxy", strOrNull(httpProxy));
      setScalarDiff("streamingBehavior", strOrNull(streamingBehavior));
      setScalarDiff("steeringMode", strOrNull(steeringMode));
      setScalarDiff("followUpMode", strOrNull(followUpMode));
      setScalarDiff("bashTimeout", numOrNull(bashTimeout));
      setScalarDiff("requestTimeoutMs", numOrNull(requestTimeoutMs));
      setObjDiff("images", { autoResize: boolOrNull(autoResizeImages) });
      setScalarDiff("hideThinkingBlock", boolOrNull(hideThinkingBlock));
      if (scope === "global") {
        setScalarDiff("cacheWarming", strOrNull(cacheWarming));
        setScalarDiff("sessionDir", strOrNull(sessionDir));
      }

      if (Object.keys(patch).length === 0) return false;

      const res = await saveDualScopeSettings({
        scope,
        projectId: project?.projectId,
        patch
      });
      setData(res);
      if (!ctx || ctx.isLatest()) {
        syncFromPayload(res);
      }
      if (res.trustRequired) {
        onTrustRequired?.();
        onNotify(uiText("项目 settings.json 已写入，需在「项目信任」中批准后才会生效"), "warning");
      }
      onConfigChanged?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存核心参数失败"));
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const coreAutoSave = useAutoSave({
    enabled: Boolean(data) && !loading && !hasExternalUpdate && (scope === "global" || Boolean(project)),
    active,
    dirty: dirtyCount > 0,
    draftKey: coreDraftKey,
    debounceMs: 600,
    onSave: handleSave
  });
  isOwnSaveRecentRef.current = coreAutoSave.isOwnSaveRecent;

  const activeFile = scope === "project" ? data?.projectPath : data?.globalPath;
  const inheritOrDefault = scope === "project" ? uiText("继承全局") : uiText("默认");

  return (
    <div class="cfg-panel-inner">
      <div class="cfg-banner">
        <div class="cfg-banner-content">
          <details class="cfg-source-details">
            <summary><strong>{scope === "project" ? uiText("正在编辑项目覆写") : uiText("正在编辑全局配置")}</strong> · <code>settings.json</code></summary>
            {activeFile && <PathCopyChip path={activeFile} />}
            <span class="cfg-field-hint">
              {scope === "project"
                ? uiText("仅修改的字段会写入 .pi/settings.json；留空项继续继承全局配置。")
                : uiText("支持深层合并对象（compaction、retry、codemode 等）的字段保留现有未知属性。")}
            </span>
          </details>
        </div>
        <button type="button" class="btn-secondary" disabled={loading} onClick={() => void load()}>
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

      <ConfigGroup collapsible icon={CodeIcon}
        title={uiText("内置工具集与 Codemode")}
        description={uiText("选择 AI 可以使用的工具，以及是否允许它组合调用。")}
        badge={renderOriginBadge("defaultTools")}
      >
        <SettingRow
          label={uiText("默认启用工具")}
          keyName="defaultTools"
          vertical
          control={
            <div class="dir-quick-roots">
              {DEFAULT_TOOL_OPTIONS.map((tool) => {
                const effList = Array.isArray(data?.effective.defaultTools)
                  ? data!.effective.defaultTools.map(String)
                  : [...DEFAULT_TOOL_OPTIONS];
                const activeList = defaultTools ?? effList;
                const checked = activeList.includes(tool);
                return (
                  <label key={tool} class="cfg-tool-pill">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const next = e.currentTarget.checked
                          ? Array.from(new Set([...activeList, tool]))
                          : activeList.filter((t) => t !== tool);
                        setDefaultTools(next);
                      }}
                    />
                    <code>{tool}</code>
                  </label>
                );
              })}
            </div>
          }
        />
        <SettingRow
          label={uiText("Codemode 工具模式")}
          keyName="codemode.mode"
          badge={renderOriginBadge("codemode")}
          control={
            <Select
              id={`${fieldIdPrefix}-core-codemode-mode`}
              label={uiText("Codemode 工具模式")}
              value={codemodeMode}
              options={[
                { value: "", label: scope === "project" ? uiText("继承全局") : uiText("跟随 Pi 默认 (on)") },
                { value: "on", label: uiText("on — 常规工具与脚本共存") },
                { value: "only", label: uiText("only — 仅通过脚本调用工具") }
              ]}
              onChange={setCodemodeMode}
            />
          }
        />
        <SettingRow
          label={uiText("Codemode 内联声明预算")}
          keyName="codemode.inlineBudget"
          badge={renderOriginBadge("codemode")}
          control={
            <input
              type="number"
              class="cfg-input is-narrow"
              min={0}
              placeholder="0"
              value={codemodeInlineBudget}
              onInput={(e) => setCodemodeInlineBudget(e.currentTarget.value)}
            />
          }
        />
        {scope === "global" ? (
          <SettingRow
            label={uiText("缓存预热")}
            keyName="cacheWarming"
            badge={renderOriginBadge("cacheWarming")}
            control={
              <Select
                id={`${fieldIdPrefix}-core-cache-warming`}
                label={uiText("缓存预热")}
                value={cacheWarming}
                options={[
                  { value: "", label: uiText("跟随 Pi 默认 (idle)") },
                  { value: "idle", label: uiText("idle — 含空闲后台预热") },
                  { value: "streaming", label: uiText("streaming — 仅流式传输期间") },
                  { value: "off", label: uiText("off — 关闭预热") }
                ]}
                onChange={setCacheWarming}
              />
            }
          />
        ) : null}
      </ConfigGroup>

      <ConfigGroup collapsible icon={CompressIcon}
        title={uiText("上下文压缩与呈现")}
        description={uiText("对话太长时如何保留上下文，以及怎样处理图片和思考过程。")}
        badge={renderOriginBadge("compaction")}
      >
        <SettingRow
          label={uiText("自动压缩上下文")}
          keyName="compaction.enabled"
          control={
            <TriStateControl
              value={compactionEnabled}
              defaultLabel={inheritOrDefault}
              ariaLabel={uiText("自动压缩上下文")}
              onChange={setCompactionEnabled}
            />
          }
        />
        <SettingRow
          label={uiText("压缩保留 Token")}
          keyName="compaction.reserveTokens"
          control={
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="16384"
              value={compactionReserve}
              onInput={(e) => setCompactionReserve(e.currentTarget.value)}
            />
          }
        />
        <SettingRow
          label={uiText("保留最近消息 Token")}
          keyName="compaction.keepRecentTokens"
          control={
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="20000"
              value={compactionKeepRecent}
              onInput={(e) => setCompactionKeepRecent(e.currentTarget.value)}
            />
          }
        />
        <SettingRow
          label={uiText("分支摘要保留 Token")}
          keyName="branchSummary.reserveTokens"
          control={
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="16384"
              value={branchSummaryReserve}
              onInput={(e) => setBranchSummaryReserve(e.currentTarget.value)}
            />
          }
        />
        <SettingRow
          label={uiText("图像自动缩放")}
          keyName="images.autoResize"
          control={
            <TriStateControl
              value={autoResizeImages}
              defaultLabel={inheritOrDefault}
              ariaLabel={uiText("图像自动缩放")}
              onChange={setAutoResizeImages}
            />
          }
        />
        <SettingRow
          label={uiText("隐藏思考块")}
          keyName="hideThinkingBlock"
          control={
            <TriStateControl
              value={hideThinkingBlock}
              defaultLabel={inheritOrDefault}
              trueLabel={uiText("隐藏")}
              falseLabel={uiText("显示")}
              ariaLabel={uiText("隐藏思考块")}
              onChange={setHideThinkingBlock}
            />
          }
        />
      </ConfigGroup>

      <ConfigGroup collapsible icon={GlobeIcon}
        title={uiText("网络、代理与重试")}
        description={uiText("连接失败、请求超时或需要网络代理时在这里调整。")}
        badge={renderOriginBadge("retry")}
      >
        <SettingRow
          label={uiText("传输协议")}
          keyName="transport"
          badge={renderOriginBadge("transport")}
          control={
            <div class="cfg-tristate" role="radiogroup" aria-label={uiText("传输协议")}>
              {([
                ["", inheritOrDefault],
                ["sse", "sse"],
                ["websocket", "ws"],
                ["auto", "auto"]
              ] as const).map(([val, label]) => (
                <button
                  key={val || "default"}
                  type="button"
                  role="radio"
                  aria-checked={transport === val}
                  class={`cfg-tristate-btn ${transport === val ? "is-active" : ""}`}
                  onClick={() => setTransport(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          }
        />
        <SettingRow
          label={uiText("HTTP 代理")}
          keyName="httpProxy"
          badge={renderOriginBadge("httpProxy")}
          control={
            <input
              type="text"
              class="cfg-input is-mono"
              placeholder="http://127.0.0.1:7890"
              value={httpProxy}
              onInput={(e) => setHttpProxy(e.currentTarget.value)}
            />
          }
        />
        <SettingRow
          label={uiText("Bash 命令超时（秒）")}
          keyName="bashTimeout"
          control={
            <input
              type="number"
              min="1"
              class="cfg-input is-mono"
              placeholder="120"
              value={bashTimeout}
              onInput={(e) => setBashTimeout(e.currentTarget.value)}
            />
          }
        />
        <SettingRow
          label={uiText("请求超时（毫秒）")}
          keyName="requestTimeoutMs"
          control={
            <input
              type="number"
              min="1000"
              class="cfg-input is-mono"
              placeholder="120000"
              value={requestTimeoutMs}
              onInput={(e) => setRequestTimeoutMs(e.currentTarget.value)}
            />
          }
        />
        <SettingRow
          label={uiText("失败自动重试")}
          keyName="retry.enabled"
          control={
            <TriStateControl
              value={retryEnabled}
              defaultLabel={inheritOrDefault}
              ariaLabel={uiText("失败自动重试")}
              onChange={setRetryEnabled}
            />
          }
        />
        <SettingRow
          label={uiText("最大重试次数")}
          keyName="retry.maxRetries"
          control={
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="3"
              value={retryMaxRetries}
              onInput={(e) => setRetryMaxRetries(e.currentTarget.value)}
            />
          }
        />
        <SettingRow
          label={uiText("重试基础间隔（ms）")}
          keyName="retry.baseDelayMs"
          control={
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="2000"
              value={retryBaseDelayMs}
              onInput={(e) => setRetryBaseDelayMs(e.currentTarget.value)}
            />
          }
        />
        <SettingRow
          label={uiText("重试上限间隔（ms）")}
          keyName="retry.maxDelayMs"
          control={
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="60000"
              value={retryMaxDelayMs}
              onInput={(e) => setRetryMaxDelayMs(e.currentTarget.value)}
            />
          }
        />
      </ConfigGroup>

      <ConfigGroup collapsible icon={ArchiveIcon}
        title={uiText("会话队列与存储")}
        description={uiText("控制运行中发送消息的默认队列行为与全局会话目录。")}
      >
        <SettingRow
          label={uiText("运行中发送默认行为")}
          keyName="streamingBehavior"
          control={
            <div class="cfg-tristate" role="radiogroup" aria-label={uiText("运行中发送默认行为")}>
              {([
                ["", inheritOrDefault],
                ["steer", uiText("插队补充")],
                ["followUp", uiText("轮后追问")]
              ] as const).map(([val, label]) => (
                <button
                  key={val || "default"}
                  type="button"
                  role="radio"
                  aria-checked={streamingBehavior === val}
                  class={`cfg-tristate-btn ${streamingBehavior === val ? "is-active" : ""}`}
                  onClick={() => setStreamingBehavior(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          }
        />
        <SettingRow
          label={uiText("插队投递模式")}
          keyName="steeringMode"
          control={
            <div class="cfg-tristate" role="radiogroup" aria-label={uiText("插队投递模式")}>
              {([
                ["", inheritOrDefault],
                ["one-at-a-time", uiText("逐条")],
                ["all", uiText("全部")]
              ] as const).map(([val, label]) => (
                <button
                  key={val || "default"}
                  type="button"
                  role="radio"
                  aria-checked={steeringMode === val}
                  class={`cfg-tristate-btn ${steeringMode === val ? "is-active" : ""}`}
                  onClick={() => setSteeringMode(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          }
        />
        <SettingRow
          label={uiText("追问投递模式")}
          keyName="followUpMode"
          control={
            <div class="cfg-tristate" role="radiogroup" aria-label={uiText("追问投递模式")}>
              {([
                ["", inheritOrDefault],
                ["one-at-a-time", uiText("逐条")],
                ["all", uiText("全部")]
              ] as const).map(([val, label]) => (
                <button
                  key={val || "default"}
                  type="button"
                  role="radio"
                  aria-checked={followUpMode === val}
                  class={`cfg-tristate-btn ${followUpMode === val ? "is-active" : ""}`}
                  onClick={() => setFollowUpMode(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          }
        />
        {scope === "global" ? (
          <SettingRow
            label={uiText("全局会话目录覆写")}
            keyName="sessionDir"
            control={
              <input
                type="text"
                class="cfg-input is-mono"
                placeholder="~/.pi/agent/sessions"
                value={sessionDir}
                onInput={(e) => setSessionDir(e.currentTarget.value)}
              />
            }
          />
        ) : null}
      </ConfigGroup>

      <PageAutoSaveStatus
        active={active}
        status={coreAutoSave.status}
        scopeText={scope === "project" ? project?.name || ".pi/settings.json" : "~/.pi/agent/settings.json"}
        errorMessage={coreAutoSave.errorMessage}
        onRetry={coreAutoSave.retryNow}
        onReset={() => {
          if (data) syncFromPayload(data);
          setErrMsg("");
          coreAutoSave.clearError();
        }}
      />
    </div>
  );
}
