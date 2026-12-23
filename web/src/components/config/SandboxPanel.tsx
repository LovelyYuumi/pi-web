import { useCallback, useEffect, useState } from "preact/hooks";
import type { OsSandboxNetworkMode, OsSandboxOverviewPayload } from "@shared/types";
import { fetchOsSandboxOverview, saveOsSandboxSettingsApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { CloseIcon, FolderIcon, LockIcon, PlusIcon, RefreshIcon, ShieldIcon } from "../Icons";
import { ConfigBlock, SettingRow, ToggleSwitch } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";

interface SandboxPanelProps {
  active: boolean;
  project: ActiveProjectSummary | null;
  configRevision?: number;
  onNotify: NotifyFn;
}

export function SandboxPanel({ active, project, configRevision = 0, onNotify }: SandboxPanelProps) {
  const [overview, setOverview] = useState<OsSandboxOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [domainDraft, setDomainDraft] = useState("");
  const [pathDraft, setPathDraft] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchOsSandboxOverview(project?.projectId);
      setOverview(data);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("读取 OS 沙箱配置失败"), "error");
    } finally {
      setLoading(false);
    }
  }, [project?.projectId, onNotify]);

  useEffect(() => {
    if (!active) return;
    void load();
  }, [active, configRevision, load]);

  const applyPatch = async (patch: {
    enabled?: boolean;
    networkMode?: OsSandboxNetworkMode;
    allowedDomains?: string[];
    extraWritablePaths?: string[];
    sandboxInFullMode?: boolean;
  }) => {
    setSaving(true);
    try {
      const updated = await saveOsSandboxSettingsApi({
        projectId: project?.projectId,
        ...patch
      });
      setOverview(updated);
      onNotify(uiText("OS 沙箱配置已保存"), "saved");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("保存 OS 沙箱配置失败"), "error");
    } finally {
      setSaving(false);
    }
  };

  const addDomain = async () => {
    if (!overview) return;
    const raw = domainDraft.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
    if (!raw) return;
    if (overview.settings.allowedDomains.includes(raw)) {
      setDomainDraft("");
      return;
    }
    const next = [...overview.settings.allowedDomains, raw];
    setDomainDraft("");
    await applyPatch({ allowedDomains: next });
  };

  const removeDomain = async (domain: string) => {
    if (!overview) return;
    await applyPatch({ allowedDomains: overview.settings.allowedDomains.filter((d) => d !== domain) });
  };

  const addWritablePath = async () => {
    if (!overview) return;
    const raw = pathDraft.trim();
    if (!raw) return;
    const next = [...overview.settings.extraWritablePaths, raw];
    setPathDraft("");
    await applyPatch({ extraWritablePaths: next });
  };

  const removeWritablePath = async (p: string) => {
    if (!overview) return;
    await applyPatch({ extraWritablePaths: overview.settings.extraWritablePaths.filter((item) => item !== p) });
  };

  if (loading && !overview) {
    return <div class="cfg-empty">{uiText("正在探测本机 OS 沙箱引擎…")}</div>;
  }

  const settings = overview?.settings;
  const networkOptions: Array<{ value: OsSandboxNetworkMode; label: string; desc: string }> = [
    {
      value: "allowlist",
      label: uiText("开发域名白名单"),
      desc: uiText("仅允许访问下方白名单域名与本机回环地址，其他外网请求拦截并提示一键加白。")
    },
    {
      value: "loopback-only",
      label: uiText("仅回环断外网"),
      desc: uiText("彻底阻断外网访问，仅允许本机 127.0.0.1 / localhost 本地服务联调。")
    },
    {
      value: "unrestricted",
      label: uiText("放开出网（仅隔离写盘）"),
      desc: uiText("内核仅隔离工作区外写入与敏感凭据读取，不限制命令行出网。")
    }
  ];

  return (
    <div class="cfg-panel-stack">
      <ConfigBlock
        icon={ShieldIcon}
        title={uiText("本机内核级沙箱引擎")}
        description={uiText("在操作系统内核层约束 bash 与受管后台进程（bg_process）的文件写入、敏感凭据读取与网络出站。")}
        actions={
          <button type="button" class="btn-ghost-sm" disabled={loading} onClick={() => void load()}>
            <RefreshIcon size={13} />
            {uiText("重新探测")}
          </button>
        }
      >
        {overview ? (
          <div class="sandbox-engine-card">
            <div class="sandbox-engine-head">
              <span class="sandbox-engine-title">
                <ShieldIcon size={15} />
                <strong>{overview.engineLabel}</strong>
              </span>
              <span class={`cfg-pill ${overview.available ? "is-ok" : "is-warn"}`}>
                {overview.available ? uiText("内核隔离可用") : uiText("已降级为 AST 守卫")}
              </span>
              {overview.dockerAvailable ? (
                <span class="cfg-pill">{uiText("已检测到 Docker（可选扩展）")}</span>
              ) : null}
              {overview.proxyPort ? (
                <span class="cfg-pill num">{uiText("代理端口 :{0}", overview.proxyPort)}</span>
              ) : overview.available && settings?.enabled && settings.networkMode !== "unrestricted" ? (
                <span class="cfg-pill">{uiText("出网代理按需就绪")}</span>
              ) : null}
            </div>
            <p class="sandbox-engine-detail">{overview.detail}</p>
            {overview.installHint ? (
              <div class="sandbox-install-hint">
                <span>{uiText("安装建议：")}</span>
                <code>{overview.installHint}</code>
              </div>
            ) : null}
          </div>
        ) : null}

        {settings ? (
          <div class="cfg-inset-list">
            <SettingRow
              label={uiText("默认启用 OS 级真沙箱")}
              description={uiText("在「敏感确认」与「智能自动」模式下自动用内核沙箱包裹命令执行；可在输入框左下角盾牌菜单中按会话随时开关。")}
              control={
                <ToggleSwitch
                  checked={settings.enabled}
                  disabled={saving || !overview?.available}
                  onChange={(enabled) => void applyPatch({ enabled })}
                  ariaLabel={uiText("默认启用 OS 级真沙箱")}
                />
              }
            />

            <SettingRow
              label={uiText("在「完全放行」模式下也启用 OS 沙箱")}
              description={uiText("默认关闭以保持完全放行零限制；开启后即使切换完全放行，命令仍受内核写边界与敏感目录禁读保护。")}
              control={
                <ToggleSwitch
                  checked={settings.sandboxInFullMode}
                  disabled={saving || !overview?.available || !settings.enabled}
                  onChange={(sandboxInFullMode) => void applyPatch({ sandboxInFullMode })}
                  ariaLabel={uiText("在完全放行模式下也启用 OS 沙箱")}
                />
              }
            />
          </div>
        ) : null}
      </ConfigBlock>

      {settings ? (
        <ConfigBlock
          icon={LockIcon}
          title={uiText("出网策略与域名白名单")}
          description={uiText("出网代理仅在 127.0.0.1 校验域名与 CONNECT 目标，绝不解密 TLS 载荷；云元数据地址（169.254.169.254）始终硬阻断。")}
        >
          <div class="sandbox-net-grid" role="radiogroup" aria-label={uiText("沙箱网络策略")}>
            {networkOptions.map((opt) => {
              const selected = settings.networkMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={saving}
                  class={`sandbox-net-option${selected ? " is-active" : ""}`}
                  onClick={() => {
                    if (!selected) void applyPatch({ networkMode: opt.value });
                  }}
                >
                  <strong>{opt.label}</strong>
                  <span>{opt.desc}</span>
                </button>
              );
            })}
          </div>

          {settings.networkMode === "allowlist" ? (
            <div class="sandbox-list-block">
              <div class="sandbox-list-head">
                <span class="sandbox-list-title">
                  {uiText("允许访问的域名（{0}）", settings.allowedDomains.length)}
                </span>
                <button
                  type="button"
                  class="btn-ghost-sm"
                  disabled={saving}
                  onClick={() => void applyPatch({ allowedDomains: [...(overview?.defaultAllowedDomains ?? [])] })}
                >
                  {uiText("恢复默认开发白名单")}
                </button>
              </div>
              <div class="sandbox-add-row">
                <input
                  type="text"
                  class="ui-input"
                  value={domainDraft}
                  disabled={saving}
                  placeholder={uiText("输入域名或通配符，例如 *.npmjs.org 或 internal.git.local")}
                  onInput={(e) => setDomainDraft((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void addDomain();
                    }
                  }}
                />
                <button type="button" class="ui-btn ui-btn-secondary" disabled={saving || !domainDraft.trim()} onClick={() => void addDomain()}>
                  <PlusIcon size={13} />
                  {uiText("添加域名")}
                </button>
              </div>
              <div class="sandbox-chip-list">
                {settings.allowedDomains.map((domain) => (
                  <span key={domain} class="sandbox-chip num">
                    <span>{domain}</span>
                    <button
                      type="button"
                      class="sandbox-chip-del"
                      disabled={saving}
                      aria-label={uiText("移除 {0}", domain)}
                      onClick={() => void removeDomain(domain)}
                    >
                      <CloseIcon size={11} />
                    </button>
                  </span>
                ))}
              </div>
              {overview?.projectAllowedDomains?.length ? (
                <p class="sandbox-project-note">
                  {overview.projectTrusted
                    ? uiText("当前项目 .pi/sandbox.json 额外放行：{0}", overview.projectAllowedDomains.join(", "))
                    : uiText("当前项目 .pi/sandbox.json 含 {0} 条域名规则（待项目信任批准后生效）", overview.projectAllowedDomains.length)}
                </p>
              ) : null}
            </div>
          ) : null}
        </ConfigBlock>
      ) : null}

      {settings ? (
        <ConfigBlock
          icon={FolderIcon}
          title={uiText("额外可写目录")}
          description={uiText("默认仅允许写入当前授权工作区与系统临时目录。如包管理器缓存或自定义构建目录位于项目外，可按绝对路径显式放行。")}
        >
          <div class="sandbox-add-row">
            <input
              type="text"
              class="ui-input"
              value={pathDraft}
              disabled={saving}
              placeholder={uiText("输入绝对路径，例如 ~/.npm 或 /tmp/custom-cache")}
              onInput={(e) => setPathDraft((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void addWritablePath();
                }
              }}
            />
            <button type="button" class="ui-btn ui-btn-secondary" disabled={saving || !pathDraft.trim()} onClick={() => void addWritablePath()}>
              <PlusIcon size={13} />
              {uiText("添加路径")}
            </button>
          </div>
          {settings.extraWritablePaths.length > 0 ? (
            <div class="sandbox-chip-list">
              {settings.extraWritablePaths.map((item) => (
                <span key={item} class="sandbox-chip num">
                  <span>{item}</span>
                  <button
                    type="button"
                    class="sandbox-chip-del"
                    disabled={saving}
                    aria-label={uiText("移除 {0}", item)}
                    onClick={() => void removeWritablePath(item)}
                  >
                    <CloseIcon size={11} />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <p class="sandbox-empty-hint">{uiText("未配置额外可写目录（仅工作区与临时目录可写）。")}</p>
          )}
        </ConfigBlock>
      ) : null}
    </div>
  );
}
