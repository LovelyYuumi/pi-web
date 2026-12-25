import { useCallback, useEffect, useState } from "preact/hooks";
import type { MissionControlPayload } from "@shared/types";
import { fetchMissionControlApi, stopBgProcessApi } from "../lib/api";
import { uiText } from "../lib/i18n";
import {
  ActivityIcon,
  AlertIcon,
  BookOpenIcon,
  CheckIcon,
  ClockIcon,
  GitBranchIcon,
  RefreshIcon,
  StopIcon,
  TargetIcon,
  TerminalIcon,
  UsersIcon
} from "./Icons";
import { Dialog } from "./ui/Dialog";
import { subagentStatusLabel } from "./SubagentRuns";

interface MissionControlModalProps {
  open: boolean;
  onClose: () => void;
  onJumpToSession: (projectId: string, sessionKey: string) => void;
  onJumpToTaskBoard?: (projectId: string, boardId: string) => void;
  onOpenMemoryDrafts: () => void;
  onOpenAutomations: () => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
}

export function MissionControlModal({
  open,
  onClose,
  onJumpToSession,
  onJumpToTaskBoard,
  onOpenMemoryDrafts,
  onOpenAutomations,
  onNotify
}: MissionControlModalProps) {
  const [data, setData] = useState<MissionControlPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchMissionControlApi();
      setData(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取任务指挥台失败"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [open, load]);

  const handleStopBg = async (sessionKey: string, processId: string) => {
    setStoppingId(processId);
    try {
      await stopBgProcessApi(sessionKey, processId);
      await load();
      onNotify?.(uiText("已停止后台进程"), "info");
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : uiText("停止后台进程失败"), "error");
    } finally {
      setStoppingId(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="l"
      title={uiText("任务指挥台")}
      description={uiText("一屏掌握全部活跃会话、待确认门禁、Worktree 分支、受管后台进程与记忆规则草案。")}
      footer={
        <div class="mc-footer">
          <button type="button" class="btn-secondary" disabled={loading} onClick={() => void load()}>
            <RefreshIcon size={13} />
            <span>{loading ? uiText("刷新中…") : uiText("刷新")}</span>
          </button>
          <button type="button" class="btn-primary" onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>
      }
    >
      <div class="mc-body">
        {errMsg ? (
          <div class="cfg-banner is-danger" role="alert">
            {errMsg}
          </div>
        ) : null}

        {data ? (
          <>
            <div class="mc-kpi-strip">
              <div class="mc-kpi">
                <span class="mc-kpi-label">{uiText("待确认队列")}</span>
                <strong class={data.waitingApprovals.length > 0 ? "is-warn" : ""}>
                  {data.waitingApprovals.length}
                </strong>
              </div>
              <div class="mc-kpi">
                <span class="mc-kpi-label">{uiText("活跃会话")}</span>
                <strong>{data.sessions.length}</strong>
              </div>
              <div class="mc-kpi">
                <span class="mc-kpi-label">{uiText("隔离 Worktree")}</span>
                <strong>{data.worktrees.length}</strong>
              </div>
              <div class="mc-kpi">
                <span class="mc-kpi-label">{uiText("后台进程")}</span>
                <strong>{data.bgProcesses.filter((p) => p.status === "running" || p.status === "starting").length}</strong>
              </div>
              <div class="mc-kpi">
                <span class="mc-kpi-label">{uiText("待审规则草案")}</span>
                <strong class={data.pendingLessonDrafts > 0 ? "is-accent" : ""}>{data.pendingLessonDrafts}</strong>
              </div>
            </div>

            {data.waitingApprovals.length > 0 ? (
              <section class="mc-section">
                <h3 class="mc-section-title">
                  <AlertIcon size={14} /> {uiText("待人工确认")} ({data.waitingApprovals.length})
                </h3>
                <div class="mc-list">
                  {data.waitingApprovals.map((item) => (
                    <button
                      key={item.sessionKey}
                      type="button"
                      class="mc-row is-warn"
                      onClick={() => {
                        onJumpToSession(item.projectId, item.sessionKey);
                        onClose();
                      }}
                    >
                      <span class="mc-row-main">
                        <strong>{item.sessionName || item.sessionId}</strong>
                        <small>
                          {item.projectName}
                          {item.waitingDialogTitle ? ` · ${item.waitingDialogTitle}` : ""}
                        </small>
                      </span>
                      <span class="cfg-origin-pill is-warn">{uiText("前往处理")}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            <section class="mc-section">
              <h3 class="mc-section-title">
                <ActivityIcon size={14} /> {uiText("活跃会话")} ({data.sessions.length})
              </h3>
              {data.sessions.length > 0 ? (
                <div class="mc-list">
                  {data.sessions.map((item) => (
                    <button
                      key={item.sessionKey}
                      type="button"
                      class="mc-row"
                      onClick={() => {
                        onJumpToSession(item.projectId, item.sessionKey);
                        onClose();
                      }}
                    >
                      <span class="mc-row-main">
                        <strong>{item.sessionName || item.sessionId}</strong>
                        <small>
                          {item.projectName}
                          {item.worktreeBranch ? ` · worktree:${item.worktreeBranch}` : ""}
                          {item.activeSubagentCount > 0 ? ` · ${uiText("{0} 子任务", item.activeSubagentCount)}` : ""}
                          {item.activeBgProcessCount > 0 ? ` · ${uiText("{0} 后台服务", item.activeBgProcessCount)}` : ""}
                        </small>
                      </span>
                      <div class="mc-row-pills">
                        {item.latestVerifyPassed === true ? (
                          <span class="cfg-origin-pill is-project">
                            <CheckIcon size={11} /> {uiText("验收通过")}
                          </span>
                        ) : item.latestVerifyPassed === false ? (
                          <span class="cfg-origin-pill is-warn">{uiText("验收待修")}</span>
                        ) : null}
                        <span class="cfg-origin-pill is-global">{item.statusLabel}</span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <p class="mc-empty">{uiText("当前没有运行中或已加载的会话。")}</p>
              )}
            </section>

            {data.subagents.length > 0 ? (
              <section class="mc-section">
                <h3 class="mc-section-title">
                  <UsersIcon size={14} /> {uiText("近期子 Agent 协同")} ({data.subagents.length})
                </h3>
                <div class="mc-list">
                  {data.subagents.slice(0, 8).map((entry) => (
                    <button
                      key={`${entry.sessionKey}:${entry.run.runId}`}
                      type="button"
                      class="mc-row"
                      onClick={() => {
                        onJumpToSession(entry.projectId, entry.sessionKey);
                        onClose();
                      }}
                    >
                      <span class="mc-row-main">
                        <strong>
                          [{entry.run.role}] {entry.run.task.slice(0, 80)}
                        </strong>
                        <small>
                          {entry.projectName}
                          {entry.run.worktreeBranch ? ` · worktree:${entry.run.worktreeBranch}` : ""}
                          {entry.run.resumable ? ` · ${uiText("可续跑")}` : ""}
                        </small>
                      </span>
                      <span class="cfg-origin-pill is-global">{subagentStatusLabel(entry.run.status)}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            {data.bgProcesses.length > 0 ? (
              <section class="mc-section">
                <h3 class="mc-section-title">
                  <TerminalIcon size={14} /> {uiText("受管后台进程")} ({data.bgProcesses.length})
                </h3>
                <div class="mc-list">
                  {data.bgProcesses.map((proc) => (
                    <div key={proc.processId} class="mc-row">
                      <span class="mc-row-main">
                        <strong>
                          {proc.label}
                          {proc.readyPort ? ` :${proc.readyPort}` : ""}
                        </strong>
                        <small>{proc.command}</small>
                      </span>
                      <div class="mc-row-pills">
                        <span class={`cfg-origin-pill ${proc.status === "running" ? "is-project" : ""}`}>
                          {proc.status === "running"
                            ? uiText("运行中")
                            : proc.status === "starting"
                              ? uiText("启动中")
                              : proc.status === "failed"
                                ? uiText("异常退出")
                                : uiText("已停止")}
                        </span>
                        {proc.status === "running" || proc.status === "starting" ? (
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            disabled={stoppingId === proc.processId}
                            onClick={() => void handleStopBg(proc.sessionKey, proc.processId)}
                          >
                            <StopIcon size={12} /> {uiText("停止")}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {data.taskBoards && data.taskBoards.length > 0 ? (
              <section class="mc-section">
                <h3 class="mc-section-title">
                  <TargetIcon size={14} /> {uiText("跨会话持久化任务板")} (
                  {data.taskBoards.reduce((sum, item) => sum + item.boards.length, 0)})
                </h3>
                <div class="mc-list">
                  {data.taskBoards.flatMap((projItem) =>
                    projItem.boards.map((b) => (
                      <button
                        key={`${projItem.projectId}:${b.id}`}
                        type="button"
                        class="mc-row"
                        onClick={() => {
                          onJumpToTaskBoard?.(projItem.projectId, b.id);
                          onClose();
                        }}
                      >
                        <span class="mc-row-main">
                          <strong>{b.title}</strong>
                          <small>
                            {projItem.projectName} · .pi/tasks/{b.id}.json ·{" "}
                            {uiText(
                              "{0}/{1} 完成 · {2} 就绪",
                              b.stats.done + b.stats.skipped,
                              b.stats.total,
                              b.stats.ready
                            )}
                          </small>
                        </span>
                        <span class={`cfg-origin-pill ${b.stats.ready > 0 ? "is-project" : "is-global"}`}>
                          {uiText("查看任务板")}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </section>
            ) : null}

            {data.worktrees.length > 0 ? (
              <section class="mc-section">
                <h3 class="mc-section-title">
                  <GitBranchIcon size={14} /> {uiText("隔离 Git Worktree")} ({data.worktrees.length})
                </h3>
                <div class="mc-list">
                  {data.worktrees.map((wt) => (
                    <div key={wt.worktreeId} class="mc-row">
                      <span class="mc-row-main">
                        <strong>{wt.branch}</strong>
                        <small>
                          {wt.projectName} · base {wt.baseBranch}
                          {wt.taskLabel ? ` · ${wt.taskLabel}` : ""}
                        </small>
                      </span>
                      <span class="cfg-origin-pill is-global">{wt.worktreeId.slice(0, 8)}</span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            <section class="mc-section mc-inbox-links">
              <button
                type="button"
                class="mc-inbox-card"
                onClick={() => {
                  onClose();
                  onOpenMemoryDrafts();
                }}
              >
                <BookOpenIcon size={15} />
                <span class="mc-row-main">
                  <strong>{uiText("记忆与规则草案")}</strong>
                  <small>
                    {data.pendingLessonDrafts > 0
                      ? uiText("有 {0} 条待审阅的 AGENTS.md / Skill 规则草案", data.pendingLessonDrafts)
                      : uiText("审阅并一键采纳跨会话沉淀的规则与 Skill")}
                  </small>
                </span>
              </button>
              <button
                type="button"
                class="mc-inbox-card"
                onClick={() => {
                  onClose();
                  onOpenAutomations();
                }}
              >
                <ClockIcon size={15} />
                <span class="mc-row-main">
                  <strong>{uiText("后台定时任务")}</strong>
                  <small>{uiText("近期执行记录：{0} 条", data.recentAutomations.length)}</small>
                </span>
              </button>
            </section>
          </>
        ) : (
          <div class="wb-empty-note">{uiText("正在加载任务指挥台…")}</div>
        )}
      </div>
    </Dialog>
  );
}
