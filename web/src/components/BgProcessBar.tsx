import { useState } from "preact/hooks";
import type { BgProcessInfo, BgProcessLogsResult } from "@shared/types";
import { fetchBgProcessLogs, restartBgProcessApi, stopBgProcessApi } from "../lib/api";
import { uiText } from "../lib/i18n";
import { RefreshIcon, StopIcon, TerminalIcon } from "./Icons";

interface BgProcessBarProps {
  sessionKey: string;
  processes: readonly BgProcessInfo[];
  compact?: boolean;
  onOpenPreviewPort?: (port: number) => void;
}

function statusLabel(status: BgProcessInfo["status"]): string {
  switch (status) {
    case "starting":
      return uiText("启动中");
    case "running":
      return uiText("运行中");
    case "failed":
      return uiText("异常退出");
    case "stopped":
      return uiText("已停止");
    default:
      return uiText("已退出");
  }
}

export function BgProcessBar({
  sessionKey,
  processes,
  compact = false,
  onOpenPreviewPort
}: BgProcessBarProps) {
  const [openLogId, setOpenLogId] = useState<string | null>(null);
  const [logs, setLogs] = useState<BgProcessLogsResult | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState("");

  if (!processes.length) return null;

  const runningCount = processes.filter((p) => p.status === "running" || p.status === "starting").length;

  const loadLogs = async (processId: string) => {
    setErrMsg("");
    try {
      const res = await fetchBgProcessLogs(sessionKey, processId, 80);
      setLogs(res);
      setOpenLogId(processId);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取后台进程日志失败"));
    }
  };

  const toggleLogs = async (processId: string) => {
    if (openLogId === processId) {
      setOpenLogId(null);
      setLogs(null);
      return;
    }
    await loadLogs(processId);
  };

  const handleStop = async (processId: string) => {
    if (busyId) return;
    setBusyId(processId);
    setErrMsg("");
    try {
      await stopBgProcessApi(sessionKey, processId);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("停止后台进程失败"));
    } finally {
      setBusyId(null);
    }
  };

  const handleRestart = async (processId: string) => {
    if (busyId) return;
    setBusyId(processId);
    setErrMsg("");
    try {
      await restartBgProcessApi(sessionKey, processId);
      setOpenLogId(null);
      setLogs(null);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("重启后台进程失败"));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div class={`bg-proc-bar ${compact ? "is-compact" : ""}`} role="region" aria-label={uiText("后台受管进程")}>
      <div class="bg-proc-head">
        <span class="bg-proc-title">
          <TerminalIcon size={13} />
          <span>{uiText("后台进程")}</span>
          <span class="bg-proc-count">
            {runningCount}/{processes.length}
          </span>
        </span>
      </div>
      {errMsg ? (
        <div class="bg-proc-err" role="alert">
          {errMsg}
        </div>
      ) : null}
      <div class="bg-proc-list">
        {processes.map((proc) => {
          const alive = proc.status === "running" || proc.status === "starting";
          const logsOpen = openLogId === proc.processId;
          return (
            <div key={proc.processId} class="bg-proc-item">
              <div class="bg-proc-row">
                <span class={`bg-proc-dot is-${proc.status}`} aria-hidden="true" />
                <span class="bg-proc-name" title={`${proc.command} (${proc.cwd})`}>
                  {proc.label}
                </span>
                {proc.readyPort ? <span class="bg-proc-port">:{proc.readyPort}</span> : null}
                <span class={`bg-proc-status is-${proc.status}`}>{statusLabel(proc.status)}</span>
                <div class="bg-proc-actions">
                  {alive && proc.readyPort && onOpenPreviewPort ? (
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      onClick={() => onOpenPreviewPort(proc.readyPort!)}
                    >
                      {uiText("预览")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    class={`btn-ghost-sm ${logsOpen ? "is-active" : ""}`}
                    onClick={() => void toggleLogs(proc.processId)}
                  >
                    {logsOpen ? uiText("收起日志") : uiText("日志")}
                  </button>
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    disabled={busyId === proc.processId}
                    aria-label={uiText("重启 {0}", proc.label)}
                    onClick={() => void handleRestart(proc.processId)}
                  >
                    <RefreshIcon size={12} />
                  </button>
                  {alive ? (
                    <button
                      type="button"
                      class="btn-ghost-sm is-danger"
                      disabled={busyId === proc.processId}
                      aria-label={uiText("停止 {0}", proc.label)}
                      onClick={() => void handleStop(proc.processId)}
                    >
                      <StopIcon size={12} />
                    </button>
                  ) : null}
                </div>
              </div>
              {logsOpen && logs ? (
                <div class="bg-proc-logs">
                  <div class="bg-proc-logs-bar">
                    <span>
                      {uiText("最近 {0} 行", logs.lines.length)}
                      {logs.truncated ? uiText("（已截断）") : ""}
                    </span>
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      onClick={() => void loadLogs(proc.processId)}
                    >
                      <RefreshIcon size={11} /> {uiText("刷新")}
                    </button>
                  </div>
                  <pre class="bg-proc-logs-pre">{logs.text || uiText("（暂无日志输出）")}</pre>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
