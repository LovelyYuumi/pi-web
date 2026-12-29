import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { StudioUpdatePhase, StudioUpdateProgress, StudioUpdateStatus } from "@shared/types";
import { version as bundledVersion } from "../../../package.json";
import { ApiError, fetchStudioUpdate } from "../lib/api";
import { checkDesktopUpdate, installDesktopUpdate, isDesktopApp } from "../lib/desktop-bridge";
import { uiText } from "../lib/i18n";
import { ArrowUpIcon, CheckIcon, CloseIcon, DownloadIcon, RefreshIcon } from "./Icons";

const UPDATE_POLL_INTERVAL = 60_000;
const PROGRESS_POLL_INTERVAL = 400;

interface DisplayProgress {
  phase: StudioUpdatePhase;
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number;
  restartOnly: boolean;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function phaseLabel(phase: StudioUpdatePhase): string {
  switch (phase) {
    case "preparing":
      return uiText("正在准备安装环境…");
    case "downloading":
      return uiText("正在下载安装包…");
    case "installing":
      return uiText("正在解压并安装新版…");
    case "setup":
      return uiText("正在同步本地运行环境…");
    case "restarting":
      return uiText("正在重启本地服务并重连…");
    case "completed":
      return uiText("更新完成，正在刷新页面…");
    default:
      return uiText("正在应用更新…");
  }
}

const FULL_STEPS: Array<{ id: "downloading" | "installing" | "setup" | "restarting"; label: () => string }> = [
  { id: "downloading", label: () => uiText("下载") },
  { id: "installing", label: () => uiText("安装") },
  { id: "setup", label: () => uiText("环境") },
  { id: "restarting", label: () => uiText("重启") }
];

function stepIndexForPhase(phase: StudioUpdatePhase): number {
  switch (phase) {
    case "preparing":
    case "downloading":
      return 0;
    case "installing":
      return 1;
    case "setup":
      return 2;
    case "restarting":
      return 3;
    case "completed":
      return 4;
    default:
      return 0;
  }
}

export function StudioVersion({ onUpdateAvailable, onInstall }: {
  onUpdateAvailable: (version: string) => void;
  onInstall: (
    version: string,
    installed: boolean,
    onStageChange?: (stage: "restarting" | "completed") => void
  ) => Promise<boolean>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const checkingRef = useRef(false);
  const peakPercentRef = useRef(0);
  const [status, setStatus] = useState<StudioUpdateStatus>();
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [actionError, setActionError] = useState("");
  const [localProgress, setLocalProgress] = useState<DisplayProgress | null>(null);

  const check = useCallback(async (refresh = false) => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      if (isDesktopApp()) {
        const nativeUpdate = await checkDesktopUpdate();
        if (nativeUpdate) {
          const update: StudioUpdateStatus = {
            currentVersion: nativeUpdate.currentVersion,
            state: nativeUpdate.available ? "available" : "current",
            latestVersion: nativeUpdate.latestVersion,
            releaseUrl: nativeUpdate.releaseUrl || "https://github.com/LovelyYuumi/pi-web/releases",
            canInstall: nativeUpdate.available,
            canRestart: false
          };
          setStatus(update);
          setCheckFailed(false);
          if (update.state === "available" && update.latestVersion) {
            onUpdateAvailable(update.latestVersion);
          }
          return;
        }
      }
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

  // Poll live backend progress while an update is downloading/installing (local or another tab).
  const serverProgress: StudioUpdateProgress | undefined = status?.progress?.active ? status.progress : undefined;
  const shouldPollProgress =
    !isDesktopApp() && (
      (applying && localProgress?.phase !== "restarting" && localProgress?.phase !== "completed") ||
      Boolean(serverProgress && serverProgress.phase !== "restarting" && serverProgress.phase !== "completed")
    );

  useEffect(() => {
    if (!shouldPollProgress) return;
    let active = true;
    const poll = async () => {
      try {
        const latest = await fetchStudioUpdate(false);
        if (!active) return;
        setStatus(latest);
        if (latest.progress?.active) {
          const nextPercent = Math.max(peakPercentRef.current, Math.min(99, Math.round(latest.progress.percent)));
          peakPercentRef.current = nextPercent;
          setLocalProgress((prev) => {
            if (prev?.phase === "restarting" || prev?.phase === "completed") return prev;
            return {
              phase: latest.progress!.phase,
              percent: nextPercent,
              downloadedBytes: latest.progress!.downloadedBytes,
              totalBytes: latest.progress!.totalBytes,
              restartOnly: prev?.restartOnly ?? false
            };
          });
        }
      } catch {
        // Ignore transient network errors while daemon prepares to restart.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), PROGRESS_POLL_INTERVAL);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [shouldPollProgress]);

  // Smoothly advance percentage during daemon restart/reconnect until reload fires.
  const isRestartingPhase = localProgress?.phase === "restarting";
  useEffect(() => {
    if (!isRestartingPhase) return;
    const timer = window.setInterval(() => {
      setLocalProgress((prev) => {
        if (!prev || prev.phase !== "restarting") return prev;
        if (prev.percent >= 98) return prev;
        const step = prev.percent < 90 ? 4 : 1;
        const nextPercent = Math.min(98, prev.percent + step);
        peakPercentRef.current = Math.max(peakPercentRef.current, nextPercent);
        return { ...prev, percent: nextPercent };
      });
    }, 600);
    return () => window.clearInterval(timer);
  }, [isRestartingPhase]);

  const install = async () => {
    if (applying || !targetVersion) return;
    const restartOnly = Boolean(status?.installedVersion);
    const startPercent = restartOnly ? 72 : 3;
    peakPercentRef.current = startPercent;
    setApplying(true);
    setActionError("");
    setLocalProgress({
      phase: restartOnly ? "restarting" : "preparing",
      percent: startPercent,
      restartOnly
    });
    let reloading = false;
    try {
      if (isDesktopApp()) {
        await installDesktopUpdate((p) => {
          const nextPercent = Math.max(peakPercentRef.current, Math.min(100, Math.round(p.percent)));
          peakPercentRef.current = nextPercent;
          setLocalProgress({
            phase: p.phase,
            percent: nextPercent,
            downloadedBytes: p.downloadedBytes,
            totalBytes: p.totalBytes,
            restartOnly: false
          });
        });
        reloading = true;
        return;
      }
      reloading = await onInstall(targetVersion, restartOnly, (stage) => {
        if (stage === "restarting") {
          const nextPercent = Math.max(peakPercentRef.current, restartOnly ? 76 : 94);
          peakPercentRef.current = nextPercent;
          setLocalProgress((prev) => ({
            phase: "restarting",
            percent: nextPercent,
            restartOnly: prev?.restartOnly ?? restartOnly
          }));
        } else if (stage === "completed") {
          peakPercentRef.current = 100;
          setLocalProgress((prev) => ({
            phase: "completed",
            percent: 100,
            restartOnly: prev?.restartOnly ?? restartOnly
          }));
        }
      });
      if (!reloading) {
        setLocalProgress(null);
        peakPercentRef.current = 0;
        await check();
      }
    } catch (error) {
      setLocalProgress(null);
      peakPercentRef.current = 0;
      setActionError(error instanceof Error ? error.message : uiText("安装更新失败，请重试。"));
      if (error instanceof ApiError && error.status === 409) await check();
    } finally {
      if (!reloading) setApplying(false);
    }
  };

  const activeProgress: DisplayProgress | null = localProgress ?? (
    serverProgress
      ? {
          phase: serverProgress.phase,
          percent: Math.max(0, Math.min(100, Math.round(serverProgress.percent))),
          downloadedBytes: serverProgress.downloadedBytes,
          totalBytes: serverProgress.totalBytes,
          restartOnly: false
        }
      : null
  );
  const isUpdating = Boolean(applying || activeProgress);
  const displayPercent = activeProgress ? activeProgress.percent : 0;

  const currentVersion = `v${status?.currentVersion ?? bundledVersion}`;
  const targetVersion = status?.installedVersion ?? (status?.state === "available" ? status.latestVersion : undefined);
  const label = isUpdating
    ? uiText("正在更新 Pi Studio（{0}%），点击查看进度", displayPercent)
    : targetVersion
      ? uiText("当前版本 {0}，可更新到 v{1}", currentVersion, targetVersion)
      : uiText("当前版本 {0}，打开版本更新", currentVersion);
  const message = status?.installedVersion ? uiText("新版已安装，重启本地服务后生效。")
    : status?.state === "offline" ? uiText("离线模式下暂停检查更新。")
    : checkFailed || status?.state === "unavailable" ? uiText("暂时无法确认最新版本，请稍后重试。")
    : status?.state === "current" ? uiText("已经是最新版本。")
    : status?.state === "available" && !status.canInstall ? uiText("请在终端运行 piw update 安装新版。")
    : targetVersion ? uiText("安装完成后会重启本地服务，再返回当前会话。") : "";

  const transferHint =
    activeProgress?.phase === "downloading" && activeProgress.downloadedBytes !== undefined
      ? activeProgress.totalBytes
        ? `${formatByteSize(activeProgress.downloadedBytes)} / ${formatByteSize(activeProgress.totalBytes)}`
        : formatByteSize(activeProgress.downloadedBytes)
      : "";
  const activeStepIdx = activeProgress ? stepIndexForPhase(activeProgress.phase) : 0;

  return <>
    <button
      type="button"
      class={`sidebar-version num${isUpdating ? " is-updating" : targetVersion ? " has-update" : ""}`}
      style={isUpdating ? ({ "--update-progress": `${displayPercent}%` } as Record<string, string>) : undefined}
      aria-label={label}
      aria-haspopup="dialog"
      data-tooltip={label}
      onClick={() => {
        setActionError("");
        dialogRef.current?.showModal();
        if (!isUpdating) void check(true);
      }}
    >
      {isUpdating ? (
        <span class="sidebar-version-progress-text">
          {activeProgress?.phase === "restarting"
            ? uiText("重启中 {0}%", displayPercent)
            : uiText("更新中 {0}%", displayPercent)}
        </span>
      ) : (
        <>
          <span>{currentVersion}</span>
          {targetVersion ? <ArrowUpIcon size={11} /> : null}
        </>
      )}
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
        {activeProgress ? (
          <div class="studio-update-progress" role="status" aria-live="polite">
            <div class="studio-update-progress-head">
              <span class="studio-update-progress-stage">
                <span class={`studio-update-pulse${activeProgress.phase === "completed" ? " is-done" : ""}`} aria-hidden="true" />
                <span>{phaseLabel(activeProgress.phase)}</span>
              </span>
              <span class="studio-update-progress-metrics num">
                {transferHint ? <span class="studio-update-progress-bytes">{transferHint}</span> : null}
                <strong class="studio-update-progress-pct">{displayPercent}%</strong>
              </span>
            </div>
            <div
              class="studio-update-progress-track"
              role="progressbar"
              aria-label={uiText("更新进度")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={displayPercent}
            >
              <div
                class={`studio-update-progress-fill${activeProgress.phase === "completed" ? " is-done" : ""}`}
                style={{ width: `${Math.max(2, displayPercent)}%` }}
              />
            </div>
            {!activeProgress.restartOnly ? (
              <ol class="studio-update-steps" aria-hidden="true">
                {FULL_STEPS.map((step, idx) => {
                  const done = idx < activeStepIdx;
                  const active = idx === activeStepIdx;
                  return (
                    <li
                      key={step.id}
                      class={`studio-update-step${done ? " is-done" : active ? " is-active" : ""}`}
                    >
                      <span class="studio-update-step-dot">
                        {done ? <CheckIcon size={9} /> : null}
                      </span>
                      <span>{step.label()}</span>
                    </li>
                  );
                })}
              </ol>
            ) : null}
          </div>
        ) : (
          <p class="studio-update-status" role="status">{checking ? uiText("正在检查更新…") : message}</p>
        )}
        {actionError ? <p class="studio-update-error" role="alert">{actionError}</p> : null}
        <footer class="studio-update-actions">
          {targetVersion && status?.releaseUrl ? <a class="studio-release-link" href={status.releaseUrl}
            target="_blank" rel="noopener noreferrer">{uiText("查看发布说明")}</a> : null}
          {targetVersion && (status?.canInstall || (status?.installedVersion && status?.canRestart)) ? <button
            type="button" class="ui-btn ui-btn-primary" disabled={isUpdating || checking} onClick={() => void install()}>
            {activeProgress?.phase === "restarting" || status.installedVersion ? <RefreshIcon size={14} /> : <DownloadIcon size={14} />}
            {isUpdating
              ? activeProgress?.phase === "restarting"
                ? uiText("重启中 {0}%", displayPercent)
                : uiText("更新中 {0}%", displayPercent)
              : status.installedVersion
                ? uiText("重启并应用")
                : uiText("安装并重启")}
          </button> : <button type="button" class="ui-btn ui-btn-secondary" disabled={checking || isUpdating || status?.state === "offline"}
            onClick={() => void check(true)}><RefreshIcon size={14} />{uiText("检查更新")}</button>}
        </footer>
      </div>
    </dialog>
  </>;
}
