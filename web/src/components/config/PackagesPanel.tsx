import { useCallback, useEffect, useState } from "preact/hooks";
import type {
  ConfigScope,
  PackageEntryInfo,
  PackageRegistryItem,
  PackageResourceFilters,
  PackagesOverviewPayload
} from "@shared/types";
import {
  fetchPackagesOverview,
  installPiPackageApi,
  removePiPackageApi,
  searchPackageRegistryApi,
  updatePackageFiltersApi,
  updatePiPackagesApi
} from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { DownloadIcon, PackageIcon, PlusIcon, RefreshIcon, SearchIcon, TrashIcon } from "../Icons";
import { ThirdPartyAgents } from "../ThirdPartyAgents";
import type { ActiveProjectSummary, NotifyFn } from "./types";

interface PackagesPanelProps {
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
  onOpenModels: () => void;
  onConfigSynced: () => void;
}

const RESOURCE_KINDS: ReadonlyArray<{ key: keyof PackageResourceFilters; label: string }> = [
  { key: "extensions", label: "扩展 (extensions)" },
  { key: "skills", label: "技能 (skills)" },
  { key: "prompts", label: "模板 (prompts)" },
  { key: "themes", label: "主题 (themes)" }
];

export function PackagesPanel({
  scope,
  project,
  onNotify,
  onTrustRequired,
  onOpenModels,
  onConfigSynced
}: PackagesPanelProps) {
  const [data, setData] = useState<PackagesOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busySource, setBusySource] = useState<string | null>(null);
  const [installSource, setInstallSource] = useState("");
  const [filterEditorKey, setFilterEditorKey] = useState<string | null>(null);
  const [registryQuery, setRegistryQuery] = useState("");
  const [registryItems, setRegistryItems] = useState<PackageRegistryItem[]>([]);
  const [registryOffline, setRegistryOffline] = useState(false);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [showThirdParty, setShowThirdParty] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      setData(await fetchPackagesOverview(project?.projectId));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取包列表失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runSearchRegistry = async (q = registryQuery) => {
    setRegistryLoading(true);
    try {
      const res = await searchPackageRegistryApi(q, 0);
      setRegistryItems(res.packages);
      setRegistryOffline(res.offline);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("检索 Pi 包市场失败"));
    } finally {
      setRegistryLoading(false);
    }
  };

  const handleInstall = async (src: string, targetScope: ConfigScope = scope) => {
    const clean = src.trim();
    if (!clean) return;
    setBusySource(clean);
    setErrMsg("");
    try {
      const res = await installPiPackageApi({
        source: clean,
        scope: targetScope,
        projectId: project?.projectId
      });
      setData(res);
      setInstallSource("");
      if (targetScope === "project") onTrustRequired?.();
      onNotify(uiText("已安装包 {0}", clean), "info");
      onConfigSynced();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("安装包失败"));
    } finally {
      setBusySource(null);
    }
  };

  const togglePackageResource = async (pkg: PackageEntryInfo, kind: keyof PackageResourceFilters, resPath: string) => {
    setBusySource(pkg.source);
    try {
      const current = pkg.filters[kind];
      const discovered = pkg.discoveredResources?.[kind] || [];
      const hasAdvancedRules = Boolean(current?.some((p) => /^[!+-]|[*?]/.test(p)));
      let nextList: string[];
      if (hasAdvancedRules && current) {
        // Preserve existing +/-/!/glob rules while explicitly overriding only this clicked asset.
        const stripped = current.filter((p) => p !== resPath && p !== `+${resPath}` && p !== `-${resPath}`);
        const currentlyEnabled =
          current.includes(resPath) || current.includes(`+${resPath}`) || (!current.includes(`-${resPath}`) && !current.includes(`!${resPath}`));
        nextList = [...stripped, currentlyEnabled ? `-${resPath}` : `+${resPath}`];
      } else if (current === undefined) {
        nextList = discovered.filter((p) => p !== resPath);
      } else if (current.includes(resPath)) {
        nextList = current.filter((p) => p !== resPath);
      } else {
        nextList = [...current, resPath];
      }
      const nextFilters: PackageResourceFilters = {
        ...pkg.filters,
        [kind]: !hasAdvancedRules && nextList.length === discovered.length ? undefined : nextList
      };
      const res = await updatePackageFiltersApi({
        source: pkg.source,
        scope: pkg.scope,
        projectId: project?.projectId,
        filters: nextFilters
      });
      setData(res);
      onConfigSynced();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("更新包资源筛选失败"));
    } finally {
      setBusySource(null);
    }
  };

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <section class="cfg-section">
        <div class="cfg-section-head">
          <div>
            <h3 class="cfg-section-title">{uiText("安装 Pi 包（npm: / git: / 本地目录）")}</h3>
            <p class="cfg-section-desc">
              {scope === "project"
                ? uiText("当前将安装到项目 .pi/settings.json（-l，受 trust.json 门禁保护）。")
                : uiText("当前将安装到全局 ~/.pi/agent/settings.json。")}
            </p>
          </div>
          <div class="cfg-row-actions">
            <button
              type="button"
              class="btn-secondary"
              disabled={busySource !== null || loading}
              onClick={async () => {
                setBusySource("__all__");
                setErrMsg("");
                try {
                  const res = await updatePiPackagesApi({ projectId: project?.projectId });
                  setData(res);
                  onNotify(uiText("已运行 pi update 更新包"), "info");
                  onConfigSynced();
                } catch (err) {
                  setErrMsg(err instanceof Error ? err.message : uiText("更新包失败"));
                } finally {
                  setBusySource(null);
                }
              }}
            >
              <RefreshIcon size={13} />
              <span>{busySource === "__all__" ? uiText("更新中…") : uiText("检查并更新全部")}</span>
            </button>
          </div>
        </div>

        <form
          class="modal-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            void handleInstall(installSource, scope);
          }}
        >
          <div class="modal-field-box" style={{ flex: 1 }}>
            <PackageIcon size={14} class="picker-search-icon" />
            <input
              type="text"
              class="clean-input modal-text-input mono"
              placeholder={uiText("例如 npm:@acme/pi-tools、git:github.com/user/repo 或 ./local-ext")}
              value={installSource}
              onInput={(e) => setInstallSource(e.currentTarget.value)}
            />
          </div>
          <button type="submit" class="btn-primary" disabled={busySource !== null || !installSource.trim()}>
            <PlusIcon size={13} />
            <span>{busySource === installSource.trim() ? uiText("安装中…") : uiText("安装到当前作用域")}</span>
          </button>
        </form>
      </section>

      <section class="cfg-section">
        <div class="cfg-section-head">
          <h3 class="cfg-section-title">{uiText("内置能力包开关 (builtin:*)")}</h3>
          <span class="cfg-field-hint">{uiText("对应 Pi 1.8.0 builtin:* 禁用/恢复条目")}</span>
        </div>
        <div class="cfg-grid-2">
          {(data?.builtins || []).map((b) => (
            <div key={b.id} class="cfg-list-row" style={{ border: "1px solid var(--border-color)", borderRadius: "10px" }}>
              <div class="cfg-list-row-main">
                <div class="cfg-list-row-title">
                  <span>{uiText(b.label)}</span>
                  <code class="cfg-field-hint">{b.id}</code>
                </div>
                <div class="cfg-list-row-sub">{uiText(b.description)}</div>
              </div>
              <label class="cfg-check-row">
                <input
                  type="checkbox"
                  checked={b.enabled}
                  disabled={busySource === b.id}
                  onChange={async (e) => {
                    setBusySource(b.id);
                    try {
                      const res = await updatePackageFiltersApi({
                        source: b.id,
                        scope,
                        projectId: project?.projectId,
                        builtinEnabled: e.currentTarget.checked
                      });
                      setData(res);
                      onConfigSynced();
                    } catch (err) {
                      setErrMsg(err instanceof Error ? err.message : uiText("切换 builtin 状态失败"));
                    } finally {
                      setBusySource(null);
                    }
                  }}
                />
                <span>{b.enabled ? uiText("已启用") : uiText("已停用")}</span>
              </label>
            </div>
          ))}
        </div>
      </section>

      <section class="cfg-section">
        <div class="cfg-section-head">
          <h3 class="cfg-section-title">
            {uiText("已配置的包与资源筛选 (")}
            {data?.packages.length ?? 0})
          </h3>
        </div>

        {!data || data.packages.length === 0 ? (
          <div class="wb-empty-note">{uiText("当前未安装外部 Pi 包；可在上方输入来源安装，或从下方 npm 社区目录搜索。")}</div>
        ) : (
          <div class="cfg-list">
            {data.packages.map((pkg) => {
              const key = `${pkg.scope}:${pkg.source}`;
              const expanded = filterEditorKey === key;
              return (
                <div key={key} class="cfg-list-row" style={{ flexDirection: "column", alignItems: "stretch", gap: "10px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
                    <div class="cfg-list-row-main">
                      <div class="cfg-list-row-title">
                        <code style={{ wordBreak: "break-all" }}>{pkg.source}</code>
                        <span class={`cfg-origin-pill ${pkg.scope === "project" ? "is-project" : ""}`}>
                          {pkg.scope === "project" ? uiText("项目") : uiText("全局")}
                        </span>
                        <span class="mini-tag">{pkg.kind}</span>
                        {pkg.version ? <span class="mini-tag">v{pkg.version}</span> : null}
                        {!pkg.installed ? <span class="cfg-origin-pill is-warn">{uiText("未在本地缓存发现")}</span> : null}
                      </div>
                      {pkg.installPath ? <div class="cfg-list-row-sub mono">{pkg.installPath}</div> : null}
                    </div>
                    <div class="cfg-row-actions">
                      <button
                        type="button"
                        class="btn-secondary"
                        onClick={() => setFilterEditorKey(expanded ? null : key)}
                      >
                        {expanded ? uiText("收起资源筛选") : uiText("资源筛选 (pi config)")}
                      </button>
                      <button
                        type="button"
                        class="btn-ghost-sm danger"
                        disabled={busySource === pkg.source}
                        onClick={async () => {
                          setBusySource(pkg.source);
                          try {
                            const res = await removePiPackageApi({
                              source: pkg.source,
                              scope: pkg.scope,
                              projectId: project?.projectId
                            });
                            setData(res);
                            onNotify(uiText("已卸载 {0}", pkg.source), "info");
                            onConfigSynced();
                          } catch (err) {
                            setErrMsg(err instanceof Error ? err.message : uiText("卸载失败"));
                          } finally {
                            setBusySource(null);
                          }
                        }}
                        aria-label={uiText("卸载 {0}", pkg.source)}
                      >
                        <TrashIcon size={13} />
                      </button>
                    </div>
                  </div>

                  {expanded ? (
                    <div style={{ padding: "10px 12px", borderRadius: "8px", background: "var(--bg-rail)", display: "flex", flexDirection: "column", gap: "8px" }}>
                      <div class="cfg-field-hint">
                        {uiText("勾选该包内允许 Pi 加载的 extensions / skills / prompts / themes 资源（未显式设置过滤时默认全部加载）：")}
                      </div>
                      {RESOURCE_KINDS.map((rk) => {
                        const list = pkg.discoveredResources?.[rk.key] || [];
                        if (list.length === 0) return null;
                        const activeFilter = pkg.filters[rk.key];
                        return (
                          <div key={rk.key}>
                            <div style={{ fontSize: "12.5px", fontWeight: 600, marginBottom: "4px" }}>{uiText(rk.label)}</div>
                            <div class="dir-quick-roots">
                              {list.map((resPath) => {
                                const enabled = activeFilter === undefined || activeFilter.includes(resPath);
                                return (
                                  <label key={resPath} class="cfg-check-row">
                                    <input
                                      type="checkbox"
                                      checked={enabled}
                                      disabled={busySource === pkg.source}
                                      onChange={() => void togglePackageResource(pkg, rk.key, resPath)}
                                    />
                                    <code style={{ fontSize: "12px" }}>{resPath}</code>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section class="cfg-section">
        <div class="cfg-section-head">
          <div>
            <h3 class="cfg-section-title">{uiText("第三方 Agent 登录与扩展预设")}</h3>
            <p class="cfg-section-desc">{uiText("内置管理 Antigravity 与 Qoder CLI 扩展，快速接通 Gemini / Claude / GPT / Qwen 账号。")}</p>
          </div>
          <button type="button" class="btn-secondary" onClick={() => setShowThirdParty((v) => !v)}>
            {showThirdParty ? uiText("收起预设") : uiText("展开配置第三方 Agent")}
          </button>
        </div>
        {showThirdParty ? (
          <ThirdPartyAgents onOpenModels={onOpenModels} onModelsReady={onConfigSynced} />
        ) : null}
      </section>

      <section class="cfg-section">
        <div class="cfg-section-head">
          <div>
            <h3 class="cfg-section-title">{uiText("社区包市场（npm keywords:pi-package）")}</h3>
            <p class="cfg-section-desc">{uiText("在线检索 npm 上的 Pi 官方与社区扩展包，一键安装到全局或当前项目。")}</p>
          </div>
          <button
            type="button"
            class="btn-secondary"
            disabled={registryLoading}
            onClick={() => void runSearchRegistry(registryQuery)}
          >
            <SearchIcon size={13} />
            <span>{registryLoading ? uiText("搜索中…") : uiText("搜索 npm 市场")}</span>
          </button>
        </div>

        <form
          class="modal-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearchRegistry(registryQuery);
          }}
        >
          <div class="modal-field-box" style={{ flex: 1 }}>
            <SearchIcon class="picker-search-icon" />
            <input
              type="text"
              class="clean-input modal-text-input"
              placeholder={uiText("输入关键词筛选 pi-package（留空列出热门包）…")}
              value={registryQuery}
              onInput={(e) => setRegistryQuery(e.currentTarget.value)}
            />
          </div>
        </form>

        {registryOffline ? (
          <div class="wb-empty-note">{uiText("当前处于离线模式 (--offline)，已跳过远程 npm 市场请求。")}</div>
        ) : registryItems.length > 0 ? (
          <div class="cfg-list">
            {registryItems.map((item) => (
              <div key={item.name} class="cfg-list-row">
                <div class="cfg-list-row-main">
                  <div class="cfg-list-row-title">
                    <span>{item.name}</span>
                    {item.version ? <span class="mini-tag">v{item.version}</span> : null}
                    {item.author ? <span class="cfg-field-hint">by {item.author}</span> : null}
                  </div>
                  {item.description ? <div class="cfg-list-row-sub">{item.description}</div> : null}
                </div>
                <div class="cfg-row-actions">
                  <button
                    type="button"
                    class="btn-secondary"
                    disabled={busySource !== null}
                    onClick={() => void handleInstall(`npm:${item.name}`, scope)}
                  >
                    <DownloadIcon size={13} />
                    <span>{uiText("安装")}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}
