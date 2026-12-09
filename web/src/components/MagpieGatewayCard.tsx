import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { MagpieModelPreview, MagpieQoderSite, MagpieStatusInfo, ProviderQuotaEntry } from "@shared/types";
import {
  disconnectMagpieApi,
  fetchMagpieStatus,
  runMagpieActionApi,
  syncMagpieToPiApi
} from "../lib/api";
import { serverText, uiText } from "../lib/i18n";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, RefreshIcon, SlidersIcon } from "./Icons";
import { InlineProviderQuota } from "./QuotaPopover";
import "../styles/magpie.css";

const MAGPIE_WEBSITE_URL = "https://usemagpie.ai";

interface MagpieGatewayCardProps {
  variant: "onboarding" | "settings";
  initialStatus?: MagpieStatusInfo | null;
  quotaEntry?: ProviderQuotaEntry;
  onStatusChange?: (status: MagpieStatusInfo) => void;
  onSynced?: (status: MagpieStatusInfo, syncedModels: number) => Promise<void> | void;
  onDisconnected?: (status: MagpieStatusInfo) => Promise<void> | void;
  onOpenModels?: () => void;
  onClose?: () => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
}

function modelGroupKey(m: MagpieModelPreview): string {
  if (m.owner && m.owner.trim()) return m.owner.trim();
  const slash = m.id.indexOf("/");
  return slash > 0 ? m.id.slice(0, slash) : "other";
}

function isQoderGroup(group: string): boolean {
  const low = group.toLowerCase();
  return low === "qoder" || low === "qoder-cn";
}

function readableModelName(m: MagpieModelPreview): { primary: string; secondary?: string } {
  const shortId = m.id.includes("/") ? m.id.slice(m.id.indexOf("/") + 1) : m.id;
  const fromDisplay = m.displayName?.trim();
  const fromName = m.name
    ?.trim()
    .replace(/\s*[·(]\s*(?:Qoder(?:\s*CN)?|Codex|Claude|Copilot|Gemini|OpenAI|Anthropic)\)?\s*$/i, "")
    .trim();
  const primary = fromDisplay || fromName || shortId;
  const sameText = primary.toLowerCase().replace(/[\s_-]+/g, "") === shortId.toLowerCase().replace(/[\s_-]+/g, "");
  return {
    primary,
    secondary: sameText ? undefined : shortId
  };
}

function defaultSelectedModelIds(status: MagpieStatusInfo): string[] {
  const availableIds = new Set(status.models.map((m) => m.id));
  if (status.configured && status.configuredModelIds.length > 0) {
    const existing = status.configuredModelIds.filter((id) => availableIds.has(id));
    if (existing.length > 0) return existing;
  }
  if (status.hasQoderModels) {
    return status.models
      .filter((m) => isQoderGroup(modelGroupKey(m)))
      .map((m) => m.id);
  }
  return status.models.map((m) => m.id);
}

function defaultExpandedGroups(status: MagpieStatusInfo, selected: ReadonlySet<string>): Set<string> {
  const expanded = new Set<string>();
  for (const m of status.models) {
    if (selected.has(m.id)) {
      expanded.add(modelGroupKey(m));
    }
  }
  if (expanded.size === 0 && status.models.length > 0) {
    expanded.add(modelGroupKey(status.models[0]!));
  }
  return expanded;
}

export function MagpieGatewayCard({
  variant,
  initialStatus,
  quotaEntry,
  onStatusChange,
  onSynced,
  onDisconnected,
  onOpenModels,
  onClose,
  onNotify
}: MagpieGatewayCardProps) {
  const [status, setStatus] = useState<MagpieStatusInfo | null>(initialStatus ?? null);
  const [gatewayInput, setGatewayInput] = useState(initialStatus?.gatewayUrl || "http://127.0.0.1:3425");
  const [showCustomUrl, setShowCustomUrl] = useState(false);
  const [checking, setChecking] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [acting, setActing] = useState<
    "install_magpie" | "cancel_magpie_install" | "uninstall_magpie" | "launch" | "login_qoder" | "cancel_qoder_login" | "disconnect" | null
  >(null);
  const [confirmingUninstall, setConfirmingUninstall] = useState(false);
  const [qoderSite, setQoderSite] = useState<MagpieQoderSite>("qoder");
  const [addToEnabledModels, setAddToEnabledModels] = useState(true);
  const [pickerExpanded, setPickerExpanded] = useState(() => !(initialStatus?.configured ?? false));
  const [errorMsg, setErrorMsg] = useState("");
  const [infoMsg, setInfoMsg] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(initialStatus ? defaultSelectedModelIds(initialStatus) : [])
  );
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => {
    const initial = new Set(initialStatus ? defaultSelectedModelIds(initialStatus) : []);
    return initialStatus ? defaultExpandedGroups(initialStatus, initial) : new Set(["qoder", "qoder-cn"]);
  });
  const selectionTouchedRef = useRef(false);
  const pickerTouchedRef = useRef(false);
  const groupsTouchedRef = useRef(false);
  const prevLoginPhaseRef = useRef<string | undefined>(initialStatus?.qoderLogin?.phase);
  const prevInstallPhaseRef = useRef<string | undefined>(initialStatus?.installState?.phase);

  const applyStatus = useCallback(
    (next: MagpieStatusInfo, options?: { autoSelectNewQoder?: boolean }) => {
      setStatus(next);
      setGatewayInput(next.gatewayUrl);
      onStatusChange?.(next);

      if (!pickerTouchedRef.current) {
        setPickerExpanded(!next.configured);
      }

      const validIds = new Set(next.models.map((m) => m.id));
      let nextSelected: Set<string>;
      if (!selectionTouchedRef.current) {
        nextSelected = new Set(defaultSelectedModelIds(next));
        setSelectedIds(nextSelected);
      } else {
        nextSelected = new Set<string>();
        setSelectedIds((prev) => {
          const kept = new Set<string>();
          for (const id of prev) {
            if (validIds.has(id)) kept.add(id);
          }
          if (options?.autoSelectNewQoder) {
            for (const m of next.models) {
              if (isQoderGroup(modelGroupKey(m))) kept.add(m.id);
            }
          }
          nextSelected = kept;
          return kept;
        });
      }

      if (!groupsTouchedRef.current && !selectionTouchedRef.current) {
        setExpandedGroups(defaultExpandedGroups(next, nextSelected));
      }
    },
    [onStatusChange]
  );

  useEffect(() => {
    if (initialStatus) {
      applyStatus(initialStatus);
    }
  }, [initialStatus, applyStatus]);

  const refreshStatus = useCallback(
    async (overrideUrl?: string, opts?: { silent?: boolean; autoSelectNewQoder?: boolean }) => {
      if (!opts?.silent) {
        setChecking(true);
        setErrorMsg("");
      }
      try {
        const res = await fetchMagpieStatus(overrideUrl ?? (showCustomUrl ? gatewayInput : undefined));
        applyStatus(res.status, { autoSelectNewQoder: opts?.autoSelectNewQoder });
        return res.status;
      } catch (err) {
        if (!opts?.silent) {
          setErrorMsg(err instanceof Error ? serverText(err.message) : uiText("检测 Magpie 状态失败"));
        }
        return null;
      } finally {
        if (!opts?.silent) setChecking(false);
      }
    },
    [applyStatus, gatewayInput, showCustomUrl]
  );

  useEffect(() => {
    if (!initialStatus) {
      void refreshStatus();
    }
  }, []);

  const qoderLogin = status?.qoderLogin;
  const qoderLoginActive =
    qoderLogin?.phase === "installing" ||
    qoderLogin?.phase === "signing_in" ||
    qoderLogin?.phase === "syncing";
  const installState = status?.installState;
  const installActive = Boolean(
    installState &&
    (installState.phase === "downloading" ||
      installState.phase === "verifying" ||
      installState.phase === "installing" ||
      installState.phase === "starting")
  );

  // Poll status while Magpie download/install or Qoder one-click login is running.
  useEffect(() => {
    if (!qoderLoginActive && !installActive) return;
    let disposed = false;
    const timer = window.setInterval(() => {
      if (disposed) return;
      void refreshStatus(undefined, { silent: true });
    }, 800);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [qoderLoginActive, installActive, refreshStatus]);

  // React once when Magpie install transitions to completed / failed.
  useEffect(() => {
    const prev = prevInstallPhaseRef.current;
    const curr = installState?.phase;
    prevInstallPhaseRef.current = curr;
    const wasRunning =
      prev === "downloading" || prev === "verifying" || prev === "installing" || prev === "starting";
    if (wasRunning && curr === "completed") {
      const msg = uiText("Magpie 已下载安装并启动，现在可一键登录 Qoder。");
      setInfoMsg(msg);
      onNotify?.(msg, "info");
      void refreshStatus(undefined, { silent: true });
    } else if (wasRunning && curr === "failed" && installState?.error) {
      setErrorMsg(serverText(installState.error));
    }
  }, [installState?.phase, installState?.error, onNotify, refreshStatus]);

  // React once when Qoder login transitions to completed / failed.
  useEffect(() => {
    const prev = prevLoginPhaseRef.current;
    const curr = qoderLogin?.phase;
    prevLoginPhaseRef.current = curr;
    const wasActive = prev === "installing" || prev === "signing_in" || prev === "syncing";
    if (wasActive && curr === "completed") {
      const msg = uiText("Qoder 登录成功，请勾选下方模型并同步到 Pi。");
      setInfoMsg(msg);
      onNotify?.(msg, "info");
      setPickerExpanded(true);
      setExpandedGroups(new Set(["qoder", "qoder-cn"]));
      void refreshStatus(undefined, { silent: true, autoSelectNewQoder: true });
    } else if (wasActive && curr === "failed" && qoderLogin?.error) {
      setErrorMsg(serverText(qoderLogin.error));
    }
  }, [qoderLogin?.phase, qoderLogin?.error, onNotify, refreshStatus]);

  const groupedModels = useMemo(() => {
    const models = status?.models ?? [];
    const map = new Map<string, MagpieModelPreview[]>();
    for (const m of models) {
      const key = modelGroupKey(m);
      const list = map.get(key) ?? [];
      list.push(m);
      map.set(key, list);
    }
    return Array.from(map.entries()).sort(([a], [b]) => {
      const aQ = isQoderGroup(a) ? 0 : 1;
      const bQ = isQoderGroup(b) ? 0 : 1;
      if (aQ !== bQ) return aQ - bQ;
      return a.localeCompare(b);
    });
  }, [status?.models]);

  const handleInstallMagpie = async () => {
    setActing("install_magpie");
    setErrorMsg("");
    setInfoMsg("");
    try {
      const res = await runMagpieActionApi("install_magpie", showCustomUrl ? gatewayInput : undefined);
      applyStatus(res.status);
      setInfoMsg(serverText(res.message));
    } catch (err) {
      setErrorMsg(err instanceof Error ? serverText(err.message) : uiText("下载安装 Magpie 失败"));
    } finally {
      setActing(null);
    }
  };

  const handleCancelMagpieInstall = async () => {
    setActing("cancel_magpie_install");
    try {
      const res = await runMagpieActionApi("cancel_magpie_install", showCustomUrl ? gatewayInput : undefined);
      applyStatus(res.status);
      setInfoMsg(serverText(res.message));
    } catch (err) {
      setErrorMsg(err instanceof Error ? serverText(err.message) : uiText("取消安装失败"));
    } finally {
      setActing(null);
    }
  };

  const handleUninstallMagpie = async () => {
    setConfirmingUninstall(false);
    setActing("uninstall_magpie");
    setErrorMsg("");
    setInfoMsg("");
    try {
      const res = await runMagpieActionApi("uninstall_magpie", showCustomUrl ? gatewayInput : undefined);
      selectionTouchedRef.current = false;
      applyStatus(res.status);
      const msg = serverText(res.message);
      setInfoMsg(msg);
      onNotify?.(msg, "info");
      await onDisconnected?.(res.status);
    } catch (err) {
      setErrorMsg(err instanceof Error ? serverText(err.message) : uiText("卸载 Magpie 失败"));
    } finally {
      setActing(null);
    }
  };

  const handleLaunch = async () => {
    setActing("launch");
    setErrorMsg("");
    setInfoMsg("");
    try {
      const res = await runMagpieActionApi("launch", showCustomUrl ? gatewayInput : undefined);
      applyStatus(res.status);
      setInfoMsg(serverText(res.message));
      window.setTimeout(() => {
        void refreshStatus();
      }, 1800);
    } catch (err) {
      setErrorMsg(err instanceof Error ? serverText(err.message) : uiText("启动 Magpie 失败"));
    } finally {
      setActing(null);
    }
  };

  const handleLoginQoder = async () => {
    setActing("login_qoder");
    setErrorMsg("");
    setInfoMsg("");
    try {
      const res = await runMagpieActionApi("login_qoder", showCustomUrl ? gatewayInput : undefined, qoderSite);
      applyStatus(res.status);
      setInfoMsg(serverText(res.message));
    } catch (err) {
      setErrorMsg(err instanceof Error ? serverText(err.message) : uiText("启动 Qoder 登录失败"));
    } finally {
      setActing(null);
    }
  };

  const handleCancelQoderLogin = async () => {
    setActing("cancel_qoder_login");
    try {
      const res = await runMagpieActionApi("cancel_qoder_login", showCustomUrl ? gatewayInput : undefined);
      applyStatus(res.status);
      setInfoMsg(serverText(res.message));
    } catch (err) {
      setErrorMsg(err instanceof Error ? serverText(err.message) : uiText("取消登录失败"));
    } finally {
      setActing(null);
    }
  };

  const handleSync = async () => {
    const chosen = Array.from(selectedIds);
    if (!status?.viaPiMagpieExtension && chosen.length === 0) {
      setErrorMsg(uiText("请先勾选至少一个要同步到 Pi 的模型。"));
      return;
    }
    setSyncing(true);
    setErrorMsg("");
    setInfoMsg("");
    try {
      const res = await syncMagpieToPiApi(
        showCustomUrl ? gatewayInput : undefined,
        status?.viaPiMagpieExtension ? undefined : chosen,
        addToEnabledModels
      );
      selectionTouchedRef.current = false;
      pickerTouchedRef.current = false;
      setPickerExpanded(false);
      applyStatus(res.status);
      const msg = res.skippedBecauseExtension
        ? uiText("已通过 pi-magpie 扩展接入，共 {0} 个可用模型", res.syncedModels)
        : res.addedToEnabledModels && res.addedToEnabledModels > 0
          ? uiText("已同步 {0} 个 Magpie 模型，并自动加入常用模型清单", res.syncedModels)
          : uiText("已同步 {0} 个已选 Magpie 模型到 Pi Studio", res.syncedModels);
      setInfoMsg(msg);
      onNotify?.(msg, "info");
      await onSynced?.(res.status, res.syncedModels);
    } catch (err) {
      setErrorMsg(err instanceof Error ? serverText(err.message) : uiText("自动配置 Magpie 失败"));
    } finally {
      setSyncing(false);
    }
  };

  const handleDisconnect = async () => {
    setActing("disconnect");
    setErrorMsg("");
    setInfoMsg("");
    try {
      const res = await disconnectMagpieApi();
      selectionTouchedRef.current = false;
      applyStatus(res.status);
      const msg = uiText("已断开 Magpie 连接");
      setInfoMsg(msg);
      onNotify?.(msg, "info");
      await onDisconnected?.(res.status);
    } catch (err) {
      setErrorMsg(err instanceof Error ? serverText(err.message) : uiText("断开 Magpie 连接失败"));
    } finally {
      setActing(null);
    }
  };

  const toggleModel = (modelId: string) => {
    selectionTouchedRef.current = true;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(modelId)) next.delete(modelId);
      else next.add(modelId);
      return next;
    });
  };

  const toggleGroup = (models: MagpieModelPreview[]) => {
    selectionTouchedRef.current = true;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = models.every((m) => next.has(m.id));
      for (const m of models) {
        if (allSelected) next.delete(m.id);
        else next.add(m.id);
      }
      return next;
    });
  };

  const toggleGroupExpanded = (group: string) => {
    groupsTouchedRef.current = true;
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  };

  const step1Done = Boolean(status?.running);
  // Step 2 only shows completed when Qoder models are actually available (avoid false checkmark when only Codex etc. exist).
  const step2Done = Boolean(status?.running && status.hasQoderModels);
  const step3Done = Boolean(status?.configured);
  const activeStep = !step1Done ? 1 : !step2Done ? 2 : !step3Done ? 3 : 4;
  const busy = checking || syncing || acting !== null || installActive;
  const selectedCount = selectedIds.size;

  const renderUninstallControl = () => {
    if (!status?.installed && !status?.running) return null;
    if (confirmingUninstall) {
      return (
        <>
          <button
            type="button"
            class="btn-ghost-sm danger"
            disabled={busy || qoderLoginActive}
            onClick={() => void handleUninstallMagpie()}
          >
            {acting === "uninstall_magpie" ? uiText("卸载中…") : uiText("确认卸载 Magpie")}
          </button>
          <button
            type="button"
            class="btn-ghost-sm"
            disabled={acting === "uninstall_magpie"}
            onClick={() => setConfirmingUninstall(false)}
          >
            {uiText("取消")}
          </button>
        </>
      );
    }
    return (
      <button
        type="button"
        class="btn-ghost-sm danger"
        disabled={busy || qoderLoginActive}
        title={uiText("断开 Pi 连接、退出并卸载本机 Magpie")}
        onClick={() => setConfirmingUninstall(true)}
      >
        {acting === "uninstall_magpie" ? uiText("卸载中…") : uiText("卸载 Magpie")}
      </button>
    );
  };

  const badgeText = status?.configured
    ? status.viaPiMagpieExtension
      ? uiText("扩展已接入")
      : uiText("已接入 · {0} 个模型", status.configuredModelCount || status.modelCount)
    : status?.running
      ? status.hasQoderModels
        ? uiText("含 {0} 个 Qoder 模型", status.qoderModelCount)
        : status.modelCount > 0
          ? uiText("网关就绪 · {0} 个模型（未登 Qoder）", status.modelCount)
          : uiText("网关已运行")
      : status?.installed
        ? uiText("已安装未启动")
        : uiText("未检测到");

  const badgeClass = status?.configured
    ? "magpie-pill is-ready"
    : status?.running
      ? "magpie-pill is-running"
      : "magpie-pill";

  const qoderSiteLabel = qoderSite === "qoder-cn" ? "Qoder CN" : "Qoder";
  const qoderActionLabel = qoderLoginActive
    ? qoderLogin?.phase === "installing"
      ? uiText("安装插件中…")
      : qoderLogin?.phase === "syncing"
        ? uiText("同步模型中…")
        : uiText("等待浏览器登录…")
    : status?.qoderPluginInstalled
      ? uiText("一键登录 {0}", qoderSiteLabel)
      : uiText("安装并登录 {0}", qoderSiteLabel);

  const showModelPicker = Boolean(
    status?.models.length && !status.viaPiMagpieExtension && (!status.configured || pickerExpanded)
  );

  return (
    <div class="magpie-guide">
      <div class="magpie-guide-head">
        <div>
          <div class="magpie-guide-title-row">
            <span class="magpie-guide-title">
              {variant === "onboarding" ? uiText("通过 Magpie 直连 Qoder 等订阅") : uiText("Magpie 本地网关")}
            </span>
            {status ? <span class={badgeClass}>{badgeText}</span> : null}
            {status?.version ? <code class="cfg-key-chip">v{status.version}</code> : null}
          </div>
          <p class="magpie-guide-sub">
            {uiText("直连 API 使用 Qoder 等订阅，完整支持 TPS、真实上下文与 Pi 原生工具，可自选要同步的模型。")}
          </p>
        </div>
        {variant === "onboarding" && onClose ? (
          <button type="button" class="btn-ghost-sm" onClick={onClose}>
            {uiText("收起")}
          </button>
        ) : null}
      </div>

      {/* Accurate 3-step progress bar */}
      <div class="magpie-steps" aria-label={uiText("配置步骤")}>
        <span class={`magpie-step${step1Done ? " is-done" : activeStep === 1 ? " is-active" : ""}`}>
          <span class="magpie-step-num">{step1Done ? <CheckIcon size={10} /> : "1"}</span>
          <span>{uiText("安装并打开 Magpie")}</span>
        </span>
        <span class={`magpie-step${step2Done ? " is-done" : activeStep === 2 ? " is-active" : ""}`}>
          <span class="magpie-step-num">{step2Done ? <CheckIcon size={10} /> : "2"}</span>
          <span>
            {step2Done
              ? uiText("已登录 Qoder")
              : status?.running && status.modelCount > 0
                ? uiText("登录 Qoder（已有其他模型）")
                : uiText("登录 Qoder 等账号")}
          </span>
        </span>
        <span class={`magpie-step${step3Done ? " is-done" : activeStep === 3 ? " is-active" : ""}`}>
          <span class="magpie-step-num">{step3Done ? <CheckIcon size={10} /> : "3"}</span>
          <span>{uiText("勾选模型并配置到 Pi")}</span>
        </span>
      </div>

      <div class="magpie-step-body">
        {!status || !status.running ? (
          <>
            {installActive ? (
              <div class="magpie-login-box" role="status" aria-live="polite">
                <div class="magpie-login-row">
                  <span>{installState?.message ? serverText(installState.message) : uiText("正在下载安装 Magpie…")}</span>
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    disabled={acting === "cancel_magpie_install"}
                    onClick={() => void handleCancelMagpieInstall()}
                  >
                    {uiText("取消")}
                  </button>
                </div>
                {typeof installState?.percent === "number" ? (
                  <div class="magpie-progress-track" aria-hidden="true">
                    <div class="magpie-progress-fill" style={{ width: `${installState.percent}%` }} />
                  </div>
                ) : null}
              </div>
            ) : status?.installed ? (
              <p class="magpie-step-text">
                {uiText("已检测到本机 Magpie，但网关未运行。点击「打开 Magpie」启动后即可继续。")}
              </p>
            ) : (
              <p class="magpie-step-text">
                {uiText("点击下方按钮自动下载官方 Magpie（校验 SHA-256 并自动启动），无需打开终端手动输入命令。")}
              </p>
            )}
            <div class="magpie-actions">
              {status?.canLaunchApp ? (
                <button type="button" class="btn-primary-sm" disabled={busy} onClick={() => void handleLaunch()}>
                  {acting === "launch" ? uiText("启动中…") : uiText("打开 Magpie")}
                </button>
              ) : status?.canInstallApp !== false ? (
                <button
                  type="button"
                  class="btn-primary-sm"
                  disabled={busy}
                  onClick={() => void handleInstallMagpie()}
                >
                  {installActive || acting === "install_magpie" ? uiText("下载安装中…") : uiText("一键下载并安装 Magpie")}
                </button>
              ) : (
                <a
                  href={MAGPIE_WEBSITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="btn-primary-sm onboard-auth-link"
                >
                  <span>{uiText("下载 Magpie")}</span>
                  <ExternalLinkIcon size={12} />
                </a>
              )}
              {!status?.installed && status?.canInstallApp !== false ? (
                <a
                  href={MAGPIE_WEBSITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="onboard-btn-secondary onboard-auth-link"
                >
                  <span>{uiText("官网下载")}</span>
                  <ExternalLinkIcon size={12} />
                </a>
              ) : null}
              <button type="button" class="onboard-btn-secondary" disabled={busy} onClick={() => void refreshStatus()}>
                <RefreshIcon size={12} />
                <span>{checking ? uiText("检测中…") : uiText("重新检测")}</span>
              </button>
              {renderUninstallControl()}
              <button
                type="button"
                class="btn-ghost-sm"
                onClick={() => setShowCustomUrl((v) => !v)}
              >
                {showCustomUrl ? uiText("隐藏地址") : uiText("自定义端口")}
              </button>
            </div>
          </>
        ) : (
          <>
            {/* Active Qoder one-click login panel */}
            {qoderLoginActive ? (
              <div class="magpie-login-box" role="status" aria-live="polite">
                <div class="magpie-login-row">
                  <span>{qoderLogin?.message ? serverText(qoderLogin.message) : uiText("正在登录 Qoder…")}</span>
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    disabled={acting === "cancel_qoder_login"}
                    onClick={() => void handleCancelQoderLogin()}
                  >
                    {uiText("取消")}
                  </button>
                </div>
                {qoderLogin?.authUrl ? (
                  <div class="magpie-actions">
                    <a
                      href={qoderLogin.authUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="btn-primary-sm onboard-auth-link"
                    >
                      <span>{uiText("打开 Qoder 授权页")}</span>
                      <ExternalLinkIcon size={12} />
                    </a>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Contextual concise status guidance */}
            {status.modelCount === 0 ? (
              <p class="magpie-step-text">
                {status.qoderPluginInstalled
                  ? uiText("Magpie 已运行且已安装 Qoder 插件，点击下方「一键登录 Qoder」即可在浏览器完成授权。")
                  : uiText("Magpie 网关已就绪，点击「安装并登录 Qoder」一键装好插件并打开浏览器登录（或先在 Magpie 添加其他订阅）。")}
              </p>
            ) : !status.hasQoderModels ? (
              <p class="magpie-step-text">
                {status.qoderPluginInstalled
                  ? uiText("已检测到 {0} 个其他模型，Qoder 尚未登录。点「一键登录 Qoder」完成授权，或先在下方勾选现有模型同步到 Pi。", status.modelCount)
                  : uiText("已检测到 {0} 个其他模型（尚未登录 Qoder）。可点「安装并登录 Qoder」直连 Qoder，或先在下方勾选需要同步的模型。", status.modelCount)}
              </p>
            ) : (
              <p class="magpie-step-text">
                {status.configured
                  ? status.viaPiMagpieExtension
                    ? uiText("已通过 pi-magpie 扩展自动接入，共 {0} 个可用模型（含 {1} 个 Qoder 模型）。", status.modelCount, status.qoderModelCount)
                    : uiText("已配置 {0} 个模型（{1}）。下方可随时增减勾选并重新同步。", status.configuredModelCount, status.gatewayUrl)
                  : uiText("已就绪 {0} 个可用模型（含 {1} 个 Qoder 模型）。默认已为你勾选 Qoder 模型，可按需调整后一键配置。", status.modelCount, status.qoderModelCount)}
              </p>
            )}

            {/* Grouped selective model picker (auto-collapsed once configured) */}
            {showModelPicker ? (
              <div class="magpie-picker">
                <div class="magpie-picker-head">
                  <span>{uiText("勾选要同步到 Pi 的模型（已选 {0} / {1}）", selectedCount, status.models.length)}</span>
                  <span class="magpie-picker-shortcuts">
                    {status.hasQoderModels ? (
                      <button
                        type="button"
                        class="magpie-picker-link"
                        onClick={() => {
                          selectionTouchedRef.current = true;
                          setSelectedIds(
                            new Set(status.models.filter((m) => isQoderGroup(modelGroupKey(m))).map((m) => m.id))
                          );
                        }}
                      >
                        {uiText("仅选 Qoder")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      class="magpie-picker-link"
                      onClick={() => {
                        selectionTouchedRef.current = true;
                        setSelectedIds(new Set(status.models.map((m) => m.id)));
                      }}
                    >
                      {uiText("全选")}
                    </button>
                    <button
                      type="button"
                      class="magpie-picker-link"
                      onClick={() => {
                        selectionTouchedRef.current = true;
                        setSelectedIds(new Set());
                      }}
                    >
                      {uiText("清空")}
                    </button>
                  </span>
                </div>
                <div class="magpie-picker-groups">
                  {groupedModels.map(([group, models]) => {
                    const groupSelected = models.filter((m) => selectedIds.has(m.id)).length;
                    const allChecked = groupSelected === models.length;
                    const expanded = expandedGroups.has(group) || groupedModels.length === 1;
                    return (
                      <div class="magpie-group" key={group}>
                        <div class="magpie-group-head">
                          <label class="magpie-group-check">
                            <input
                              type="checkbox"
                              checked={allChecked}
                              onChange={() => toggleGroup(models)}
                            />
                            <span>{group}</span>
                            <span class="magpie-group-count">
                              {groupSelected}/{models.length}
                            </span>
                          </label>
                          {groupedModels.length > 1 ? (
                            <button
                              type="button"
                              class="magpie-group-toggle"
                              onClick={() => toggleGroupExpanded(group)}
                            >
                              {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                              <span>{expanded ? uiText("收起") : uiText("展开")}</span>
                            </button>
                          ) : null}
                        </div>
                        {expanded ? (
                          <div class="magpie-group-models">
                            {models.map((m) => {
                              const checked = selectedIds.has(m.id);
                              const { primary, secondary } = readableModelName(m);
                              return (
                                <label
                                  key={m.id}
                                  class={`magpie-model-option${checked ? " is-selected" : ""}`}
                                  title={`${m.name} (${m.id} · ${m.api})`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleModel(m.id)}
                                  />
                                  <span>{primary}</span>
                                  {secondary ? <span class="magpie-model-option-id">{secondary}</span> : null}
                                </label>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                {status.hasEnabledModelsScope ? (
                  <label class="magpie-scope-check">
                    <input
                      type="checkbox"
                      checked={addToEnabledModels}
                      onChange={(e) => setAddToEnabledModels(e.currentTarget.checked)}
                    />
                    <span>{uiText("同时加入常用模型清单（enabledModels），同步后在对话中直接可见")}</span>
                  </label>
                ) : null}
              </div>
            ) : null}

            {quotaEntry ? <InlineProviderQuota entry={quotaEntry} /> : null}

            <div class="magpie-actions">
              {!status.hasQoderModels && status.canInstallPlugin ? (
                <>
                  <div class="magpie-site-switch" role="group" aria-label={uiText("选择 Qoder 站点")}>
                    <button
                      type="button"
                      class={`magpie-site-btn${qoderSite === "qoder" ? " is-active" : ""}`}
                      disabled={busy || qoderLoginActive}
                      onClick={() => setQoderSite("qoder")}
                    >
                      {uiText("国际版")}
                    </button>
                    <button
                      type="button"
                      class={`magpie-site-btn${qoderSite === "qoder-cn" ? " is-active" : ""}`}
                      disabled={busy || qoderLoginActive}
                      onClick={() => setQoderSite("qoder-cn")}
                    >
                      {uiText("国内版 CN")}
                    </button>
                  </div>
                  <button
                    type="button"
                    class={status.modelCount === 0 || !status.configured ? "btn-primary-sm" : "onboard-btn-secondary"}
                    disabled={busy || qoderLoginActive}
                    onClick={() => void handleLoginQoder()}
                  >
                    {qoderActionLabel}
                  </button>
                </>
              ) : null}

              {status.configured && !status.viaPiMagpieExtension && !pickerExpanded ? (
                <>
                  {onOpenModels ? (
                    <button type="button" class="btn-primary-sm" onClick={onOpenModels}>
                      {uiText("打开模型管理")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    class="onboard-btn-secondary"
                    disabled={busy}
                    onClick={() => {
                      pickerTouchedRef.current = true;
                      setPickerExpanded(true);
                    }}
                  >
                    <SlidersIcon size={12} />
                    <span>{uiText("调整模型（{0}）", status.configuredModelCount || selectedCount)}</span>
                  </button>
                </>
              ) : status.models.length > 0 && !status.viaPiMagpieExtension ? (
                <>
                  <button
                    type="button"
                    class={status.hasQoderModels || status.configured ? "btn-primary-sm" : "onboard-btn-secondary"}
                    disabled={busy || selectedCount === 0}
                    onClick={() => void handleSync()}
                  >
                    {syncing
                      ? uiText("配置中…")
                      : status.configured
                        ? uiText("同步已选的 {0} 个模型", selectedCount)
                        : uiText("配置已选的 {0} 个模型到 Pi", selectedCount)}
                  </button>
                  {status.configured ? (
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      onClick={() => {
                        pickerTouchedRef.current = true;
                        setPickerExpanded(false);
                      }}
                    >
                      {uiText("收起列表")}
                    </button>
                  ) : null}
                </>
              ) : null}

              {status.canLaunchApp ? (
                <button type="button" class="onboard-btn-secondary" disabled={busy} onClick={() => void handleLaunch()}>
                  <ExternalLinkIcon size={12} />
                  <span>{acting === "launch" ? uiText("启动中…") : uiText("打开 Magpie")}</span>
                </button>
              ) : null}

              <button type="button" class="onboard-btn-secondary" disabled={busy} onClick={() => void refreshStatus()}>
                <RefreshIcon size={12} />
                <span>{checking ? uiText("检测中…") : uiText("重新检测")}</span>
              </button>

              {status.configured && !status.viaPiMagpieExtension ? (
                <button
                  type="button"
                  class="btn-ghost-sm danger"
                  disabled={busy}
                  onClick={() => void handleDisconnect()}
                >
                  {acting === "disconnect" ? uiText("断开中…") : uiText("断开连接")}
                </button>
              ) : null}

              {renderUninstallControl()}

              <button
                type="button"
                class="btn-ghost-sm"
                onClick={() => setShowCustomUrl((v) => !v)}
              >
                {showCustomUrl ? uiText("隐藏地址") : uiText("自定义端口")}
              </button>
            </div>
          </>
        )}

        {showCustomUrl ? (
          <form
            class="magpie-addr-row"
            onSubmit={(e) => {
              e.preventDefault();
              void refreshStatus(gatewayInput);
            }}
          >
            <input
              type="url"
              class="onboard-input is-mono"
              value={gatewayInput}
              placeholder="http://127.0.0.1:3425"
              aria-label={uiText("Magpie 网关地址")}
              onInput={(e) => setGatewayInput(e.currentTarget.value)}
            />
            <button type="submit" class="onboard-btn-secondary" disabled={busy}>
              {uiText("检测地址")}
            </button>
          </form>
        ) : null}

        {status?.error && !errorMsg ? <p class="magpie-inline-error" role="alert">{serverText(status.error)}</p> : null}
        {errorMsg ? <p class="magpie-inline-error" role="alert">{errorMsg}</p> : null}
        {infoMsg ? <p class="magpie-inline-info" role="status">{infoMsg}</p> : null}

        <p class="magpie-footnote">
          {uiText("提示：Qoder 直连依赖 Magpie 社区插件；Google Antigravity 建议继续使用 ACP 方式接入以降低账号风险。")}
        </p>
      </div>
    </div>
  );
}
