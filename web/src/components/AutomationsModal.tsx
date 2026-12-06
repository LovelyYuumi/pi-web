import { useEffect, useMemo, useState } from "preact/hooks";
import type {
  AutomationDefinition,
  AutomationMisfirePolicy,
  AutomationMode,
  AutomationRunRecord,
  AutomationsOverviewPayload,
  RegisteredProject
} from "@shared/types";
import {
  cancelAutomationRunApi,
  createAutomationApi,
  deleteAutomationApi,
  fetchAutomations,
  runAutomationNowApi,
  updateAutomationApi
} from "../lib/api";
import { serverText, uiText } from "../lib/i18n";
import { SafeMarkdown } from "../lib/markdown";

interface AutomationsModalProps {
  open: boolean;
  projects: RegisteredProject[];
  currentProjectId: string;
  refreshSeq: number;
  onClose: () => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
}

const CRON_PRESETS: Array<{ label: string; expr: string }> = [
  { label: "每日 09:00", expr: "0 9 * * *" },
  { label: "工作日 09:30", expr: "30 9 * * 1-5" },
  { label: "每小时整点", expr: "0 * * * *" },
  { label: "每周一 09:00", expr: "0 9 * * 1" }
];

function formatTime(ts?: number): string {
  if (!ts) return "—";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function statusLabel(status: AutomationRunRecord["status"]): string {
  switch (status) {
    case "running":
      return uiText("运行中");
    case "completed":
      return uiText("已完成");
    case "failed":
      return uiText("失败");
    case "cancelled":
      return uiText("已取消");
    case "timed_out":
      return uiText("超时终止");
    case "budget_exceeded":
      return uiText("费用超限");
    case "interrupted":
      return uiText("已中断");
  }
}

export function AutomationsModal({
  open,
  projects,
  currentProjectId,
  refreshSeq,
  onClose,
  onNotify
}: AutomationsModalProps) {
  const [tab, setTab] = useState<"schedules" | "runs">("schedules");
  const [overview, setOverview] = useState<AutomationsOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState(currentProjectId);
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [mode, setMode] = useState<AutomationMode>("read-only");
  const [misfirePolicy, setMisfirePolicy] = useState<AutomationMisfirePolicy>("skip");
  const [maxDurationSec, setMaxDurationSec] = useState(300);
  const [maxSubagents, setMaxSubagents] = useState(0);
  const [maxCostUsd, setMaxCostUsd] = useState(2);
  const [prompt, setPrompt] = useState("");

  const localTz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);
  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.projectId, p.name])),
    [projects]
  );

  const reload = () => {
    setLoading(true);
    void fetchAutomations()
      .then((res) => {
        setOverview(res);
        setErrorText(null);
      })
      .catch((err) => {
        setErrorText(err instanceof Error ? serverText(err.message) : uiText("读取定时巡检列表失败"));
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!open) return;
    setProjectId((prev) => prev || currentProjectId || projects[0]?.projectId || "");
    reload();
  }, [open, refreshSeq]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const selectedRun =
    overview?.runs.find((r) => r.runId === selectedRunId) ?? overview?.runs[0] ?? null;

  const handleCreate = async (e: Event) => {
    e.preventDefault();
    if (busy || !name.trim() || !prompt.trim() || !projectId) return;
    setBusy(true);
    setErrorText(null);
    try {
      const res = await createAutomationApi({
        name: name.trim(),
        projectId,
        prompt: prompt.trim(),
        cron: cron.trim(),
        timezone: localTz,
        mode,
        misfirePolicy,
        maxDurationSec,
        maxSubagents,
        maxCostUsd
      });
      setOverview(res.overview);
      setCreating(false);
      setName("");
      setPrompt("");
      onNotify?.(uiText("已创建定时巡检任务：{0}", res.automation.name), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("创建定时巡检失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleEnabled = async (auto: AutomationDefinition) => {
    if (busy) return;
    setBusy(true);
    setErrorText(null);
    try {
      const res = await updateAutomationApi(auto.id, { enabled: !auto.enabled });
      setOverview(res.overview);
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("切换任务状态失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleRunNow = async (auto: AutomationDefinition) => {
    if (busy) return;
    setBusy(true);
    setErrorText(null);
    try {
      const res = await runAutomationNowApi(auto.id);
      setOverview(res.overview);
      setSelectedRunId(res.run.runId);
      setTab("runs");
      onNotify?.(uiText("已在后台启动巡检：{0}（关闭页面后仍继续运行）", auto.name), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("启动巡检失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRun = async (runId: string) => {
    if (busy) return;
    setBusy(true);
    setErrorText(null);
    try {
      const res = await cancelAutomationRunApi(runId);
      setOverview(res.overview);
      onNotify?.(uiText("已取消巡检任务"), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("取消巡检失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (auto: AutomationDefinition) => {
    if (busy) return;
    setBusy(true);
    setErrorText(null);
    try {
      const res = await deleteAutomationApi(auto.id);
      setOverview(res.overview);
      onNotify?.(uiText("已删除定时巡检任务：{0}", auto.name), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("删除任务失败"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      class="git-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div class="auto-modal-card" role="dialog" aria-modal="true" aria-label={uiText("定时自治巡检 (Automations)")}>
        <div class="git-modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <h3 class="git-modal-title">{uiText("定时自治巡检 (Automations)")}</h3>
            {overview && overview.activeRunCount > 0 ? (
              <span class="auto-status-pill is-running">
                {uiText("运行中 · {0}", overview.activeRunCount)}
              </span>
            ) : null}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <button type="button" class="btn-ghost-sm" disabled={loading || busy} onClick={reload}>
              {uiText("刷新")}
            </button>
            <button type="button" class="btn-ghost-sm" disabled={busy} onClick={onClose}>
              {uiText("关闭")}
            </button>
          </div>
        </div>

        <div class="auto-safety-note">
          {uiText("安全护栏：无人值守任务永久禁止直接写入母项目目录、禁止自动执行 .pi/worktree-setup.sh，所有审批请求自动拒绝，超时按 POSIX 进程组清理并接入 piw status 停机保护。")}
        </div>

        <div class="auto-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "schedules"}
            class={`cmdp-tab${tab === "schedules" ? " is-active" : ""}`}
            onClick={() => setTab("schedules")}
          >
            {uiText("定时任务 ({0})", overview?.automations.length ?? 0)}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "runs"}
            class={`cmdp-tab${tab === "runs" ? " is-active" : ""}`}
            onClick={() => setTab("runs")}
          >
            {uiText("巡检报告 ({0})", overview?.runs.length ?? 0)}
          </button>
          {tab === "schedules" ? (
            <button
              type="button"
              class="btn-primary-sm"
              style={{ marginLeft: "auto" }}
              disabled={busy || projects.length === 0}
              onClick={() => setCreating((v) => !v)}
            >
              {creating ? uiText("收起表单") : uiText("+ 新建定时巡检")}
            </button>
          ) : null}
        </div>

        {errorText ? <div class="git-commit-error">{errorText}</div> : null}

        {tab === "schedules" ? (
          <div class="auto-body">
            {creating ? (
              <form class="auto-form" onSubmit={(e) => void handleCreate(e)}>
                <div class="auto-form-grid">
                  <label class="wt-modal-field">
                    <span>{uiText("任务名称")}</span>
                    <input
                      type="text"
                      class="wt-modal-input"
                      value={name}
                      disabled={busy}
                      placeholder={uiText("例如：每日只读代码安全与依赖巡检")}
                      onInput={(e) => setName((e.target as HTMLInputElement).value)}
                    />
                  </label>
                  <label class="wt-modal-field">
                    <span>{uiText("目标项目")}</span>
                    <select
                      class="wt-modal-input"
                      value={projectId}
                      disabled={busy}
                      onChange={(e) => setProjectId((e.target as HTMLSelectElement).value)}
                    >
                      {projects.map((p) => (
                        <option key={p.projectId} value={p.projectId}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div class="auto-form-grid">
                  <label class="wt-modal-field">
                    <span>{uiText("5 段 Cron 表达式（时区：{0}）", localTz)}</span>
                    <input
                      type="text"
                      class="wt-modal-input"
                      value={cron}
                      disabled={busy}
                      placeholder="0 9 * * 1-5"
                      onInput={(e) => setCron((e.target as HTMLInputElement).value)}
                    />
                    <div class="auto-preset-row">
                      {CRON_PRESETS.map((p) => (
                        <button
                          key={p.expr}
                          type="button"
                          class="btn-ghost-sm"
                          disabled={busy}
                          onClick={() => setCron(p.expr)}
                        >
                          {uiText(p.label)}
                        </button>
                      ))}
                    </div>
                  </label>

                  <label class="wt-modal-field">
                    <span>{uiText("执行隔离模式")}</span>
                    <select
                      class="wt-modal-input"
                      value={mode}
                      disabled={busy}
                      onChange={(e) => setMode((e.target as HTMLSelectElement).value as AutomationMode)}
                    >
                      <option value="read-only">{uiText("只读巡检 (强制 PI_STUDIO_FORCE_READ_ONLY)")}</option>
                      <option value="isolated-worktree">{uiText("隔离 Worktree（仅副本分支，不触碰母目录）")}</option>
                    </select>
                  </label>
                </div>

                <div class="auto-form-grid">
                  <label class="wt-modal-field">
                    <span>{uiText("休眠错过策略")}</span>
                    <select
                      class="wt-modal-input"
                      value={misfirePolicy}
                      disabled={busy}
                      onChange={(e) =>
                        setMisfirePolicy((e.target as HTMLSelectElement).value as AutomationMisfirePolicy)
                      }
                    >
                      <option value="skip">{uiText("跳过错过的周期（推荐，唤醒不风暴）")}</option>
                      <option value="run-once">{uiText("合并补跑一次（24h 内最多补 1 次）")}</option>
                    </select>
                  </label>
                  <label class="wt-modal-field">
                    <span>{uiText("单次超时上限（秒，30–1800）")}</span>
                    <input
                      type="number"
                      class="wt-modal-input"
                      min={30}
                      max={1800}
                      value={maxDurationSec}
                      disabled={busy}
                      onInput={(e) => setMaxDurationSec(Number((e.target as HTMLInputElement).value) || 300)}
                    />
                  </label>
                </div>

                <div class="auto-form-grid">
                  <label class="wt-modal-field">
                    <span>{uiText("子 Agent 数量上限（0–3）")}</span>
                    <input
                      type="number"
                      class="wt-modal-input"
                      min={0}
                      max={3}
                      value={maxSubagents}
                      disabled={busy}
                      onInput={(e) => setMaxSubagents(Math.max(0, Math.min(3, Math.round(Number((e.target as HTMLInputElement).value) || 0))))}
                    />
                  </label>
                  <label class="wt-modal-field">
                    <span>{uiText("单次费用上限（USD，0.05–50）")}</span>
                    <input
                      type="number"
                      class="wt-modal-input"
                      min={0.05}
                      max={50}
                      step={0.1}
                      value={maxCostUsd}
                      disabled={busy}
                      onInput={(e) => setMaxCostUsd(Math.max(0.05, Math.min(50, Number((e.target as HTMLInputElement).value) || 2)))}
                    />
                  </label>
                </div>

                <label class="wt-modal-field">
                  <span>{uiText("巡检提示词")}</span>
                  <textarea
                    class="git-commit-textarea"
                    value={prompt}
                    disabled={busy}
                    placeholder={uiText("例如：只读检查最近变更中的潜在 Bug、TODO 与测试覆盖缺口，输出 Markdown 巡检报告。")}
                    onInput={(e) => setPrompt((e.target as HTMLTextAreaElement).value)}
                  />
                </label>

                <div class="git-modal-footer">
                  <button type="button" class="btn-ghost-sm" disabled={busy} onClick={() => setCreating(false)}>
                    {uiText("取消")}
                  </button>
                  <button
                    type="submit"
                    class="btn-primary-sm"
                    disabled={busy || !name.trim() || !prompt.trim() || !cron.trim()}
                  >
                    {uiText("保存定时任务")}
                  </button>
                </div>
              </form>
            ) : null}

            {!overview || overview.automations.length === 0 ? (
              <div class="wb-empty-note">
                {uiText("尚未配置定时自治巡检任务。点击右上角「+ 新建定时巡检」可创建只读巡检或隔离 Worktree 定时任务。")}
              </div>
            ) : (
              <div class="auto-list">
                {overview.automations.map((auto) => (
                  <div key={auto.id} class="auto-item">
                    <div class="auto-item-main">
                      <div class="auto-item-top">
                        <strong>{auto.name}</strong>
                        <span class="auto-mode-tag">
                          {auto.mode === "read-only" ? uiText("只读") : uiText("隔离 Worktree")}
                        </span>
                        <span class="auto-cron-tag">{auto.cron}</span>
                        {auto.lastRunStatus ? (
                          <span class={`auto-status-pill is-${auto.lastRunStatus}`}>
                            {statusLabel(auto.lastRunStatus)}
                          </span>
                        ) : null}
                      </div>
                      <div class="auto-item-sub">
                        {projectNameById.get(auto.projectId) || auto.projectId} · {auto.timezone} ·{" "}
                        {uiText("上次运行：{0}", formatTime(auto.lastRunAt))}
                      </div>
                      <div class="auto-item-prompt">{auto.prompt}</div>
                    </div>
                    <div class="auto-item-actions">
                      <button
                        type="button"
                        class="btn-primary-sm"
                        disabled={busy}
                        onClick={() => void handleRunNow(auto)}
                      >
                        {uiText("立即巡检")}
                      </button>
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        disabled={busy}
                        onClick={() => void handleToggleEnabled(auto)}
                      >
                        {auto.enabled ? uiText("暂停") : uiText("启用")}
                      </button>
                      <button
                        type="button"
                        class="btn-ghost-sm danger"
                        disabled={busy}
                        onClick={() => void handleDelete(auto)}
                      >
                        {uiText("删除")}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div class="auto-runs-layout">
            <div class="auto-runs-sidebar">
              {!overview || overview.runs.length === 0 ? (
                <div class="wb-empty-note">{uiText("尚无巡检运行记录。")}</div>
              ) : (
                overview.runs.map((run) => (
                  <button
                    key={run.runId}
                    type="button"
                    class={`auto-run-row${selectedRun?.runId === run.runId ? " is-active" : ""}`}
                    onClick={() => setSelectedRunId(run.runId)}
                  >
                    <div class="auto-run-row-top">
                      <span class="auto-run-name">{run.automationName}</span>
                      <span class={`auto-status-pill is-${run.status}`}>{statusLabel(run.status)}</span>
                    </div>
                    <div class="auto-run-row-meta">
                      <span>{formatTime(run.startedAt)}</span>
                      <span>{run.trigger === "manual" ? uiText("手动") : uiText("定时")}</span>
                    </div>
                  </button>
                ))
              )}
            </div>

            <div class="auto-run-detail">
              {selectedRun ? (
                <>
                  <div class="auto-run-detail-head">
                    <div>
                      <strong>{selectedRun.automationName}</strong>
                      <div class="auto-item-sub">
                        {formatTime(selectedRun.startedAt)}
                        {selectedRun.endedAt ? ` → ${formatTime(selectedRun.endedAt)}` : ""}
                        {selectedRun.provider && selectedRun.modelId
                          ? ` · ${selectedRun.provider}/${selectedRun.modelId}`
                          : ""}
                        {selectedRun.worktreeBranch ? ` · Worktree: ${selectedRun.worktreeBranch}` : ""}
                        {selectedRun.deniedDialogsCount > 0
                          ? ` · ${uiText("自动拒绝审批 {0} 次", selectedRun.deniedDialogsCount)}`
                          : ""}
                      </div>
                    </div>
                    {selectedRun.status === "running" ? (
                      <button
                        type="button"
                        class="btn-danger-sm"
                        disabled={busy}
                        onClick={() => void handleCancelRun(selectedRun.runId)}
                      >
                        {uiText("中止运行")}
                      </button>
                    ) : null}
                  </div>
                  {selectedRun.errorMessage ? (
                    <div class="git-commit-error">{serverText(selectedRun.errorMessage)}</div>
                  ) : null}
                  {selectedRun.reportMarkdown ? (
                    <div class="auto-report-markdown">
                      <SafeMarkdown text={selectedRun.reportMarkdown} />
                    </div>
                  ) : selectedRun.status === "running" ? (
                    <div class="wb-empty-note">{uiText("后台正在运行巡检中；你可以关闭页面，稍后回来查看完整报告。")}</div>
                  ) : (
                    <div class="wb-empty-note">{uiText("本次运行无报告输出。")}</div>
                  )}
                </>
              ) : (
                <div class="wb-empty-note">{uiText("从左侧选择一条运行记录查看巡检报告。")}</div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
