import { useCallback, useEffect, useState } from "preact/hooks";
import type { ConfigOrigin, ConfigScope, DualScopeSettingsPayload } from "@shared/types";
import { fetchDualScopeSettings, saveDualScopeSettings } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { CheckIcon, RefreshIcon, UndoIcon } from "../Icons";
import { SchemaJsonEditor } from "./SchemaJsonEditor";
import type { ActiveProjectSummary, NotifyFn } from "./types";

interface CoreSettingsPanelProps {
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

export function CoreSettingsPanel({
  scope,
  project,
  editorMode,
  onNotify,
  onTrustRequired,
  onConfigChanged
}: CoreSettingsPanelProps) {
  const [data, setData] = useState<DualScopeSettingsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  // Structured fields representing scoped target (global or project override)
  const [defaultTools, setDefaultTools] = useState<string[] | null>(null);
  const [codemodeEnabled, setCodemodeEnabled] = useState<string>("");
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
      setCodemodeEnabled(typeof cm.enabled === "boolean" ? String(cm.enabled) : "");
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

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchDualScopeSettings(project?.projectId);
      setData(res);
      syncFromPayload(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取 Pi 设置失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId, syncFromPayload]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (data) syncFromPayload(data);
  }, [scope, data, syncFromPayload]);

  if (editorMode === "json") {
    return (
      <SchemaJsonEditor
        file="settings"
        scope={scope}
        projectId={project?.projectId}
        onNotify={onNotify}
        onSaved={() => {
          void load();
          onConfigChanged?.();
        }}
      />
    );
  }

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

  const handleSave = async () => {
    if (scope === "project" && !project) return;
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

      if (defaultTools !== null) patch.defaultTools = defaultTools;
      setObjDiff("codemode", { enabled: boolOrNull(codemodeEnabled) });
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

      const res = await saveDualScopeSettings({
        scope,
        projectId: project?.projectId,
        patch
      });
      setData(res);
      syncFromPayload(res);
      if (res.trustRequired) {
        onTrustRequired?.();
        onNotify(uiText("项目 settings.json 已写入，需在「项目信任」中批准后才会生效"), "warning");
      } else {
        onNotify(uiText("核心参数已保存并同步到 Pi"), "info");
      }
      onConfigChanged?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存核心参数失败"));
    } finally {
      setSaving(false);
    }
  };

  const activeFile = scope === "project" ? data?.projectPath : data?.globalPath;

  return (
    <div class="cfg-panel-inner">
      <div class="cfg-banner">
        <div class="cfg-banner-content">
          <div>
            <strong>{scope === "project" ? uiText("正在编辑项目覆写") : uiText("正在编辑全局配置")}</strong>
            {" · "}
            <code>{activeFile || "settings.json"}</code>
          </div>
          <span class="cfg-field-hint">
            {scope === "project"
              ? uiText("仅修改的字段会写入 .pi/settings.json；留空项继续继承全局配置。")
              : uiText("支持深层合并对象（compaction、retry、codemode 等）的字段保留现有未知属性。")}
          </span>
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

      <section class="cfg-section">
        <div class="cfg-section-head">
          <h3 class="cfg-section-title">{uiText("内置工具集与 Codemode (1.8.0)")}</h3>
          {renderOriginBadge("defaultTools")}
        </div>
        <div class="dir-quick-roots">
          {DEFAULT_TOOL_OPTIONS.map((tool) => {
            const effList = Array.isArray(data?.effective.defaultTools)
              ? data!.effective.defaultTools.map(String)
              : [...DEFAULT_TOOL_OPTIONS];
            const activeList = defaultTools ?? effList;
            const checked = activeList.includes(tool);
            return (
              <label key={tool} class="cfg-check-row">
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

        <div class="cfg-grid-2">
          <div class="cfg-field">
            <div class="cfg-field-label-row">
              <label class="cfg-field-label">{uiText("Codemode 工具编排 (codemode.enabled)")}</label>
              {renderOriginBadge("codemode")}
            </div>
            <select
              class="cfg-select"
              value={codemodeEnabled}
              onChange={(e) => setCodemodeEnabled(e.currentTarget.value)}
            >
              <option value="">{scope === "project" ? uiText("继承全局") : uiText("跟随 Pi 默认")}</option>
              <option value="true">{uiText("启用 (true)")}</option>
              <option value="false">{uiText("停用 (false)")}</option>
            </select>
          </div>
          {scope === "global" ? (
            <div class="cfg-field">
              <div class="cfg-field-label-row">
                <label class="cfg-field-label">{uiText("缓存预热 (cacheWarming · 仅全局)")}</label>
                {renderOriginBadge("cacheWarming")}
              </div>
              <select
                class="cfg-select"
                value={cacheWarming}
                onChange={(e) => setCacheWarming(e.currentTarget.value)}
              >
                <option value="">{uiText("跟随 Pi 默认 (idle)")}</option>
                <option value="idle">{uiText("idle — 含空闲后台预热")}</option>
                <option value="streaming">{uiText("streaming — 仅流式传输期间")}</option>
                <option value="off">{uiText("off — 关闭预热")}</option>
              </select>
            </div>
          ) : null}
        </div>
      </section>

      <section class="cfg-section">
        <div class="cfg-section-head">
          <h3 class="cfg-section-title">{uiText("上下文压缩与分支摘要")}</h3>
          {renderOriginBadge("compaction")}
        </div>
        <div class="cfg-grid-3">
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("自动压缩 (compaction.enabled)")}</label>
            <select class="cfg-select" value={compactionEnabled} onChange={(e) => setCompactionEnabled(e.currentTarget.value)}>
              <option value="">{scope === "project" ? uiText("继承全局") : uiText("默认启用")}</option>
              <option value="true">{uiText("启用")}</option>
              <option value="false">{uiText("关闭")}</option>
            </select>
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("保留 Token (reserveTokens)")}</label>
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="16384"
              value={compactionReserve}
              onInput={(e) => setCompactionReserve(e.currentTarget.value)}
            />
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("保留最近消息 (keepRecentTokens)")}</label>
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="20000"
              value={compactionKeepRecent}
              onInput={(e) => setCompactionKeepRecent(e.currentTarget.value)}
            />
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("分支摘要保留 (branchSummary.reserveTokens)")}</label>
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="16384"
              value={branchSummaryReserve}
              onInput={(e) => setBranchSummaryReserve(e.currentTarget.value)}
            />
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("图像自动缩放 (images.autoResize)")}</label>
            <select class="cfg-select" value={autoResizeImages} onChange={(e) => setAutoResizeImages(e.currentTarget.value)}>
              <option value="">{scope === "project" ? uiText("继承全局") : uiText("默认启用")}</option>
              <option value="true">{uiText("启用")}</option>
              <option value="false">{uiText("关闭")}</option>
            </select>
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("隐藏思考块 (hideThinkingBlock)")}</label>
            <select class="cfg-select" value={hideThinkingBlock} onChange={(e) => setHideThinkingBlock(e.currentTarget.value)}>
              <option value="">{scope === "project" ? uiText("继承全局") : uiText("默认显示")}</option>
              <option value="true">{uiText("隐藏")}</option>
              <option value="false">{uiText("显示")}</option>
            </select>
          </div>
        </div>
      </section>

      <section class="cfg-section">
        <div class="cfg-section-head">
          <h3 class="cfg-section-title">{uiText("网络、代理与自动重试")}</h3>
          {renderOriginBadge("retry")}
        </div>
        <div class="cfg-grid-2">
          <div class="cfg-field">
            <div class="cfg-field-label-row">
              <label class="cfg-field-label">{uiText("传输协议 (transport)")}</label>
              {renderOriginBadge("transport")}
            </div>
            <select class="cfg-select" value={transport} onChange={(e) => setTransport(e.currentTarget.value)}>
              <option value="">{scope === "project" ? uiText("继承全局") : uiText("默认 (sse)")}</option>
              <option value="sse">sse</option>
              <option value="websocket">websocket</option>
              <option value="auto">auto</option>
            </select>
          </div>
          <div class="cfg-field">
            <div class="cfg-field-label-row">
              <label class="cfg-field-label">{uiText("HTTP 代理 (httpProxy)")}</label>
              {renderOriginBadge("httpProxy")}
            </div>
            <input
              type="text"
              class="cfg-input is-mono"
              placeholder="http://127.0.0.1:7890"
              value={httpProxy}
              onInput={(e) => setHttpProxy(e.currentTarget.value)}
            />
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("Bash 命令超时（秒，bashTimeout）")}</label>
            <input
              type="number"
              min="1"
              class="cfg-input is-mono"
              placeholder="120"
              value={bashTimeout}
              onInput={(e) => setBashTimeout(e.currentTarget.value)}
            />
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("请求超时（毫秒，requestTimeoutMs）")}</label>
            <input
              type="number"
              min="1000"
              class="cfg-input is-mono"
              placeholder="120000"
              value={requestTimeoutMs}
              onInput={(e) => setRequestTimeoutMs(e.currentTarget.value)}
            />
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("自动重试 (retry.enabled)")}</label>
            <select class="cfg-select" value={retryEnabled} onChange={(e) => setRetryEnabled(e.currentTarget.value)}>
              <option value="">{scope === "project" ? uiText("继承全局") : uiText("默认启用")}</option>
              <option value="true">{uiText("启用")}</option>
              <option value="false">{uiText("关闭")}</option>
            </select>
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("最大重试次数 (retry.maxRetries)")}</label>
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="3"
              value={retryMaxRetries}
              onInput={(e) => setRetryMaxRetries(e.currentTarget.value)}
            />
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("重试基础间隔 (baseDelayMs)")}</label>
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="2000"
              value={retryBaseDelayMs}
              onInput={(e) => setRetryBaseDelayMs(e.currentTarget.value)}
            />
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("重试上限间隔 (maxDelayMs)")}</label>
            <input
              type="number"
              min="0"
              class="cfg-input is-mono"
              placeholder="60000"
              value={retryMaxDelayMs}
              onInput={(e) => setRetryMaxDelayMs(e.currentTarget.value)}
            />
          </div>
        </div>
      </section>

      <section class="cfg-section">
        <div class="cfg-section-head">
          <h3 class="cfg-section-title">{uiText("会话队列与全局存储")}</h3>
        </div>
        <div class="cfg-grid-3">
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("运行中发送默认行为 (streamingBehavior)")}</label>
            <select class="cfg-select" value={streamingBehavior} onChange={(e) => setStreamingBehavior(e.currentTarget.value)}>
              <option value="">{scope === "project" ? uiText("继承全局") : uiText("默认")}</option>
              <option value="steer">steer</option>
              <option value="followUp">followUp</option>
            </select>
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("插队投递模式 (steeringMode)")}</label>
            <select class="cfg-select" value={steeringMode} onChange={(e) => setSteeringMode(e.currentTarget.value)}>
              <option value="">{scope === "project" ? uiText("继承全局") : uiText("默认 (one-at-a-time)")}</option>
              <option value="one-at-a-time">one-at-a-time</option>
              <option value="all">all</option>
            </select>
          </div>
          <div class="cfg-field">
            <label class="cfg-field-label">{uiText("追问投递模式 (followUpMode)")}</label>
            <select class="cfg-select" value={followUpMode} onChange={(e) => setFollowUpMode(e.currentTarget.value)}>
              <option value="">{scope === "project" ? uiText("继承全局") : uiText("默认 (one-at-a-time)")}</option>
              <option value="one-at-a-time">one-at-a-time</option>
              <option value="all">all</option>
            </select>
          </div>
          {scope === "global" ? (
            <div class="cfg-field is-span-2">
              <label class="cfg-field-label">{uiText("全局会话目录覆写 (sessionDir · 仅全局)")}</label>
              <input
                type="text"
                class="cfg-input is-mono"
                placeholder="~/.pi/agent/sessions"
                value={sessionDir}
                onInput={(e) => setSessionDir(e.currentTarget.value)}
              />
            </div>
          ) : null}
        </div>
      </section>

      <div class="cfg-sticky-bar">
        <span class="cfg-field-hint">
          {scope === "project"
            ? uiText("将写入 {0} 并实时刷新活跃会话", project?.name || ".pi/settings.json")
            : uiText("将写入 ~/.pi/agent/settings.json 并实时刷新活跃会话")}
        </span>
        <button type="button" class="btn-primary" disabled={saving || loading} onClick={() => void handleSave()}>
          <CheckIcon size={13} />
          <span>{saving ? uiText("保存中…") : uiText("保存核心参数")}</span>
        </button>
      </div>
    </div>
  );
}
