import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { StudioUpdateStatus } from "@shared/types";
import { version as bundledVersion } from "../../../package.json";
import { fetchStudioUpdate, installStudioUpdate, restartService } from "../lib/api";
import { uiText } from "../lib/i18n";
import { ArrowUpIcon, CloseIcon, DownloadIcon, RefreshIcon } from "./Icons";

const UPDATE_POLL_INTERVAL = 60_000;

export function StudioVersion({ projectId, onUpdateAvailable, onReconnect }: {
  projectId: string;
  onUpdateAvailable: (version: string) => void;
  onReconnect: (handoffCode: string) => Promise<void>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const checkingRef = useRef(false);
  const [status, setStatus] = useState<StudioUpdateStatus>();
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [actionError, setActionError] = useState("");
  const check = useCallback(async (refresh = false) => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      const update = await fetchStudioUpdate(refresh);
      setStatus(update);
      setCheckFailed(false);
      if (update.state === "available" && update.latestVersion && !update.installedVersion) {
        onUpdateAvailable(update.latestVersion);
      }
    } catch {
      setCheckFailed(true);
    } finally {
      checkingRef.current = false;
      setChecking(false);
    }
  }, [onUpdateAvailable]);

  useEffect(() => {
    const checkVisible = () => { if (!document.hidden) void check(); };
    const recheckVisible = () => { if (!document.hidden) void check(true); };
    checkVisible();
    window.addEventListener("focus", recheckVisible);
    window.addEventListener("online", recheckVisible);
    document.addEventListener("visibilitychange", recheckVisible);
    const timer = window.setInterval(checkVisible, UPDATE_POLL_INTERVAL);
    return () => {
      window.removeEventListener("focus", recheckVisible);
      window.removeEventListener("online", recheckVisible);
      document.removeEventListener("visibilitychange", recheckVisible);
      window.clearInterval(timer);
    };
  }, [check]);

  const install = async () => {
    if (applying || !status) return;
    setApplying(true);
    setActionError("");
    try {
      if (status.installedVersion) {
        const result = await restartService(false, projectId);
        await onReconnect(result.handoffCode);
      } else if (status.canInstall && status.latestVersion) {
        const result = await installStudioUpdate(status.latestVersion, projectId);
        setStatus((current) => current && { ...current, installedVersion: result.installedVersion });
        if (result.handoffCode) await onReconnect(result.handoffCode);
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : uiText("安装更新失败，请重试。"));
    } finally {
      setApplying(false);
    }
  };

  const currentVersion = `v${status?.currentVersion ?? bundledVersion}`;
  const targetVersion = status?.installedVersion ?? (status?.state === "available" ? status.latestVersion : undefined);
  const label = targetVersion ? uiText("当前版本 {0}，可更新到 v{1}", currentVersion, targetVersion) : uiText("当前版本 {0}，打开版本更新", currentVersion);
  const message = status?.installedVersion ? uiText("新版已安装，重启本地服务后生效。")
    : status?.state === "offline" ? uiText("离线模式下暂停检查更新。")
    : checkFailed || status?.state === "unavailable" ? uiText("暂时无法确认最新版本，请稍后重试。")
    : status?.state === "current" ? uiText("已经是最新版本。")
    : status?.state === "available" && !status.canInstall ? uiText("请在终端运行 piw update 安装新版。")
    : targetVersion ? uiText("安装完成后会重启本地服务，再返回当前会话。") : "";

  return <>
    <button type="button" class={`sidebar-version num${targetVersion ? " has-update" : ""}`}
      aria-label={label} aria-haspopup="dialog" data-tooltip={label}
      onClick={() => { setActionError(""); dialogRef.current?.showModal(); void check(true); }}>
      <span>{currentVersion}</span>{targetVersion ? <ArrowUpIcon size={11} /> : null}
    </button>
    <dialog ref={dialogRef} class="modal-dialog studio-update" aria-labelledby="studio-update-title">
      <div class="studio-update-inner">
        <header class="studio-update-header">
          <h1 id="studio-update-title">{uiText("Pi Studio 更新")}</h1>
          <button type="button" autofocus class="ui-icon-btn ui-icon-btn-sm"
            aria-label={uiText("关闭")} onClick={() => dialogRef.current?.close()}><CloseIcon size={16} /></button>
        </header>
        <dl class="studio-update-versions">
          <div><dt>{uiText("当前版本")}</dt><dd class="num">{currentVersion}</dd></div>
          {targetVersion ? <div class="studio-update-target">
            <dt>{status?.installedVersion ? uiText("已安装版本") : uiText("可用更新")}</dt><dd class="num">v{targetVersion}</dd>
          </div> : null}
        </dl>
        <p class="studio-update-status" role="status">{applying ? uiText("正在应用更新…") : checking ? uiText("正在检查更新…") : message}</p>
        {actionError ? <p class="studio-update-error" role="alert">{actionError}</p> : null}
        <footer class="studio-update-actions">
          {targetVersion && status?.releaseUrl ? <a class="studio-release-link" href={status.releaseUrl}
            target="_blank" rel="noopener noreferrer">{uiText("查看发布说明")}</a> : null}
          {targetVersion && (status?.canInstall || status?.installedVersion) ? <button
            type="button" class="ui-btn ui-btn-primary" disabled={applying || checking} onClick={() => void install()}>
            <DownloadIcon size={14} />{status.installedVersion ? uiText("重启并应用") : uiText("安装并重启")}
          </button> : <button type="button" class="ui-btn ui-btn-secondary" disabled={checking || status?.state === "offline"}
            onClick={() => void check(true)}><RefreshIcon size={14} />{uiText("检查更新")}</button>}
        </footer>
      </div>
    </dialog>
  </>;
}
