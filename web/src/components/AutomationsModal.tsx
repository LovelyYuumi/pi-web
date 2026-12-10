import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  AutomationDefinition,
  AutomationMisfirePolicy,
  AutomationMode,
  AutomationRunRecord,
  AutomationsOverviewPayload,
  ModelConfigPayload,
  RegisteredProject,
  ThinkingLevel
} from "@shared/types";
import {
  cancelAutomationRunApi,
  createAutomationApi,
  deleteAutomationApi,
  fetchAutomations,
  fetchModelConfig,
  runAutomationNowApi,
  updateAutomationApi
} from "../lib/api";
import { serverText, thinkingLevelText, uiText } from "../lib/i18n";
import { supportsPiToolGuard } from "@shared/provider-capabilities";
import type { AutomationTab } from "../lib/url-route";
import { SafeMarkdown } from "../lib/markdown";
import { ChevronLeftIcon, ClockIcon, InfoIcon, PlusIcon, RefreshIcon } from "./Icons";
import { Select } from "./Select";

interface ScheduledTasksProps {
  open: boolean;
  projects: RegisteredProject[];
  currentProjectId: string;
  refreshSeq: number;
  tab: AutomationTab;
  runId?: string;
  onNavigate: (tab: AutomationTab, runId?: string) => void;
  onClose: () => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
}

type Frequency = "once" | "hourly" | "daily" | "weekdays" | "weekly" | "custom";

const TASK_EXAMPLES = [
  { name: "晨间计划", prompt: "根据我提供的任务和优先事项，拟一份今天的计划，列出三个可完成的目标。" },
  { name: "每周计划", prompt: "列出下周可以执行的三个目标，并把每项拆成可检查的小步骤。" },
  { name: "项目进度", prompt: "汇总项目最近的变更、待办和下一步建议。" }
];

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const FREQUENCIES: ReadonlyArray<{ value: Frequency; label: string }> = [
  { value: "once", label: "仅一次" }, { value: "daily", label: "每天" },
  { value: "weekdays", label: "工作日" }, { value: "weekly", label: "每周" },
  { value: "hourly", label: "每小时整点" },
  { value: "custom", label: "自定义 Cron" }
];
const STANDARD_THINKING: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];
const modelKey = (model: NonNullable<AutomationDefinition["model"]>) => JSON.stringify([model.provider, model.id]);

function TaskSelect<Value extends string>({ id, label, value, options, onChange, disabled, help }: {
  id: string;
  label: string;
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string }>;
  onChange: (value: Value) => void;
  disabled?: boolean;
  help?: { label: string; text: string };
}) {
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = id + "-help";
  return <div class="wt-modal-field">
    <div class="auto-select-label">
      <label for={id}>{label}</label>
      {help ? <button type="button" class="ui-icon-btn ui-icon-btn-sm auto-select-help"
        aria-label={help.label} aria-expanded={helpOpen} aria-controls={helpId}
        data-tooltip={helpOpen ? undefined : help.label} onClick={() => setHelpOpen((open) => !open)}>
        <InfoIcon size={15} />
      </button> : null}
    </div>
    <Select id={id} label={label} className="auto-select" value={value}
      describedBy={help && helpOpen ? helpId : undefined}
      options={options} onChange={onChange} disabled={disabled} />
    {help ? <p id={helpId} class="auto-field-note auto-select-explanation" hidden={!helpOpen}>{help.text}</p> : null}
  </div>;
}

function scheduleFields(cron: string): { frequency: Frequency; time: string; weekday: string } {
  const [minute, hour, dom, month, day] = cron.trim().split(/\s+/);
  if (minute === "0" && hour === "*" && dom === "*" && month === "*" && day === "*") {
    return { frequency: "hourly", time: "09:00", weekday: "1" };
  }
  const fallback = { frequency: "custom", time: "09:00", weekday: "1" } as const;
  if (!minute || !hour || !day || dom !== "*" || month !== "*" ||
    !/^(?:[0-5]?\d)$/.test(minute) || !/^(?:[01]?\d|2[0-3])$/.test(hour)) return fallback;
  const frequency = day === "*" ? "daily" : day === "1-5" ? "weekdays" : /^[0-6]$/.test(day) ? "weekly" : "custom";
  return { frequency, time: hour.padStart(2, "0") + ":" + minute.padStart(2, "0"), weekday: frequency === "weekly" ? day : "1" };
}

function localDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function scheduleLabel(auto: AutomationDefinition): string {
  if (auto.runAt !== undefined) return uiText("单次 {0}", formatTime(auto.runAt));
  const { frequency, time, weekday } = scheduleFields(auto.cron);
  if (frequency === "daily") return uiText("每天 {0}", time);
  if (frequency === "hourly") return uiText("每小时整点");
  if (frequency === "weekdays") return uiText("工作日 {0}", time);
  if (frequency === "weekly") return uiText("每周 {0} {1}", uiText(WEEKDAYS[Number(weekday)]!), time);
  return auto.cron;
}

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

export function ScheduledTasks({
  open,
  projects,
  currentProjectId,
  refreshSeq,
  tab,
  runId,
  onNavigate,
  onClose,
  onNotify
}: ScheduledTasksProps) {
  const [overview, setOverview] = useState<AutomationsOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [form, setForm] = useState<AutomationDefinition | "new" | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);

  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [cron, setCron] = useState("0 9 * * *");
  const [frequency, setFrequency] = useState<Frequency>("daily");
  const [time, setTime] = useState("09:00");
  const [weekday, setWeekday] = useState("1");
  const [runAt, setRunAt] = useState("");
  const [timezone, setTimezone] = useState("");
  const [mode, setMode] = useState<AutomationMode>("read-only");
  const [misfirePolicy, setMisfirePolicy] = useState<AutomationMisfirePolicy>("skip");
  const [maxDurationSec, setMaxDurationSec] = useState(300);
  const [maxSubagents, setMaxSubagents] = useState(0);
  const [maxCostUsd, setMaxCostUsd] = useState(2);
  const [prompt, setPrompt] = useState("");
  const [modelConfig, setModelConfig] = useState<ModelConfigPayload | null>(null);
  const [modelLoadFailed, setModelLoadFailed] = useState(false);
  const [model, setModel] = useState<AutomationDefinition["model"]>();
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel | "">("");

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
        setErrorText(err instanceof Error ? serverText(err.message) : uiText("读取定时任务列表失败"));
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (open) reload();
  }, [open, refreshSeq]);

  useEffect(() => {
    if (!open || !form) return;
    let current = true;
    void fetchModelConfig()
      .then((config) => {
        if (!current) return;
        setModelConfig(config);
        setModelLoadFailed(false);
      })
      .catch(() => { if (current) setModelLoadFailed(true); });
    return () => { current = false; };
  }, [open, form]);

  useLayoutEffect(() => {
    if (open && form && tab === "schedules") nameInput.current?.focus();
  }, [open, form, tab]);

  useEffect(() => {
    // The first-project screen does not have a chat WebSocket yet.
    if (!open || currentProjectId || busy) return;
    let disposed = false;
    const timer = window.setInterval(() => {
      void fetchAutomations()
        .then((res) => { if (!disposed) setOverview(res); })
        .catch(() => {});
    }, 3000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [open, currentProjectId, busy]);

  if (!open) return null;

  const selectedRun =
    (runId ? overview?.runs.find((r) => r.runId === runId) : overview?.runs[0]) ?? null;
  const models = modelConfig?.availableModels ?? [];
  const modelOptions = models.filter((item) => item.supportsPiToolGuard !== false && supportsPiToolGuard(item.provider));
  // A project task starts Pi in that project, where trusted settings can override the global default.
  const defaultProvider = projectId ? undefined : modelConfig?.settings.defaultProvider;
  const defaultModel = defaultProvider
    ? models.find((item) => item.id === modelConfig?.settings.defaultModel && item.provider === defaultProvider)
    : undefined;
  const selectedModel = model ? modelOptions.find((item) => modelKey(item) === modelKey(model)) : defaultModel;
  const defaultBlocked = !model && (defaultModel?.supportsPiToolGuard === false || !supportsPiToolGuard(defaultProvider));
  const supportedLevels = selectedModel?.reasoning ? selectedModel.thinkingLevels ?? STANDARD_THINKING
    : selectedModel ? ["off"] as const : [];
  const visibleLevels = new Set<ThinkingLevel>(supportedLevels);
  if (thinkingLevel) visibleLevels.add(thinkingLevel);
  const thinkingOptions = [
    { value: "" as const, label: uiText("跟随模型默认值") },
    ...[...visibleLevels].map((level) => ({ value: level, label: thinkingLevelText(level) }))
  ];
  const selectableModels = [
    { value: "", label: defaultModel ? uiText("Pi 默认模型（{0}）", defaultModel.name) : uiText("Pi 默认模型") },
    ...modelOptions.map((item) => ({ value: modelKey(item), label: `${item.name} (${item.provider})` }))
  ];
  if (model && !selectedModel) selectableModels.push({ value: modelKey(model), label: `${model.id} (${model.provider})` });

  const openForm = (auto?: AutomationDefinition, example?: typeof TASK_EXAMPLES[number]) => {
    const timing = scheduleFields(auto?.cron ?? "0 9 * * *");
    if (tab !== "schedules") onNavigate("schedules");
    setErrorText(null);
    setForm(auto ?? "new");
    setName(auto?.name ?? (example ? uiText(example.name) : ""));
    setPrompt(auto?.prompt ?? (example ? uiText(example.prompt) : ""));
    setProjectId(auto?.projectId ?? (example?.name === "项目进度" ? currentProjectId : ""));
    setFrequency(auto?.runAt !== undefined ? "once" : timing.frequency);
    setTime(timing.time);
    setWeekday(timing.weekday);
    setRunAt(localDateTime(auto?.runAt ?? Date.now() + 60 * 60_000));
    setCron(auto?.cron || "0 9 * * *");
    setTimezone(auto?.timezone ?? localTz);
    setMode(auto?.mode ?? "read-only");
    setMisfirePolicy(auto?.misfirePolicy ?? "skip");
    setMaxDurationSec(auto?.maxDurationSec ?? 300);
    setMaxSubagents(auto?.maxSubagents ?? 0);
    setMaxCostUsd(auto ? auto.maxCostUsd ?? 0 : 2);
    setModel(auto?.model);
    setThinkingLevel(auto?.thinkingLevel ?? "");
  };

  const handleSave = async (e: Event) => {
    e.preventDefault();
    if (busy || !form || !name.trim() || !prompt.trim() || defaultBlocked) return;
    const [hour, minute] = time.split(":");
    const expression = frequency === "custom" ? cron.trim() : frequency === "once" ? "" :
      frequency === "hourly" ? "0 * * * *" :
      `${Number(minute)} ${Number(hour)} * * ${frequency === "weekly" ? weekday : frequency === "weekdays" ? "1-5" : "*"}`;
    const timestamp = frequency === "once" ? new Date(runAt).getTime() : undefined;
    setBusy(true);
    setErrorText(null);
    try {
      const fields = {
        name: name.trim(), projectId, prompt: prompt.trim(), cron: expression,
        timezone: frequency === "once" ? localTz : timezone.trim(), mode, misfirePolicy,
        maxDurationSec, maxSubagents
      };
      const res = form === "new"
        ? await createAutomationApi({ ...fields, model, thinkingLevel: thinkingLevel || undefined, runAt: timestamp, maxCostUsd: maxCostUsd || undefined })
        : await updateAutomationApi(form.id, { ...fields, model: model ?? null, thinkingLevel: thinkingLevel || null,
          runAt: timestamp ?? null, maxCostUsd: maxCostUsd || null });
      setOverview(res.overview);
      setForm(null);
      onNotify?.(uiText("已保存任务：{0}", res.automation.name), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("保存定时任务失败"));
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
      onNavigate("runs", res.run.runId);
      onNotify?.(uiText("已开始运行任务：{0}", auto.name), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("启动任务失败"));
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
      onNotify?.(uiText("已取消任务"), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("取消任务失败"));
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
      onNotify?.(uiText("已删除任务：{0}", auto.name), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("删除任务失败"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main class="automation-workspace" aria-labelledby="scheduled-tasks-title">
      <div class="automation-content">
        <header class="auto-page-head">
          <button type="button" class="ui-btn ui-btn-ghost" onClick={onClose}>
            <ChevronLeftIcon size={14} />{uiText("返回对话")}
          </button>
          <button type="button" class="ui-icon-btn ui-icon-btn-sm" aria-label={uiText("刷新")}
            data-tooltip={uiText("刷新")} disabled={loading || busy} onClick={reload}><RefreshIcon /></button>
        </header>
        <div class="auto-title-row">
          <div>
            <h1 id="scheduled-tasks-title">{uiText("定时任务")}</h1>
            <p>{uiText("按计划执行指令，在这里查看每次运行的结果。")}</p>
          </div>
          <button type="button" class="ui-btn ui-btn-primary" disabled={busy} onClick={() => openForm()}>
            <PlusIcon size={14} />{uiText("新建任务")}
          </button>
        </div>
        <nav class="auto-tabs" aria-label={uiText("定时任务")}>
          <button type="button" aria-pressed={tab === "schedules"} class={`auto-tab${tab === "schedules" ? " is-active" : ""}`}
            onClick={() => onNavigate("schedules")}>{uiText("任务 ({0})", overview?.automations.length ?? 0)}</button>
          <button type="button" aria-pressed={tab === "runs"} class={`auto-tab${tab === "runs" ? " is-active" : ""}`}
            onClick={() => onNavigate("runs")}>{uiText("运行记录 ({0})", overview?.runs.length ?? 0)}</button>
          {overview && overview.activeRunCount > 0 ? <span class="auto-status-pill is-running">
            {uiText("运行中 {0}", overview.activeRunCount)}</span> : null}
        </nav>

        {errorText ? <div class="git-commit-error" role="alert">{errorText}</div> : null}

        {tab === "schedules" ? (
          <div class="auto-body">
            {form ? (
              <form class="auto-form" onSubmit={(event) => void handleSave(event)}>
                <h2>{uiText(form === "new" ? "安排任务" : "编辑任务")}</h2>
                <label class="wt-modal-field">
                  <span>{uiText("任务名称")}</span>
                  <input ref={nameInput} required class="wt-modal-input" value={name} disabled={busy}
                    onInput={(e) => setName(e.currentTarget.value)} placeholder={uiText("例如：晨间简报")} />
                </label>
                <label class="wt-modal-field">
                  <span>{uiText("要做什么？")}</span>
                  <textarea required rows={4} class="git-commit-textarea" value={prompt} disabled={busy}
                    onInput={(e) => setPrompt(e.currentTarget.value)} />
                </label>
                <fieldset class="auto-form-group">
                  <legend>{uiText("运行计划")}</legend>
                  <div class="auto-form-grid">
                    <TaskSelect id="task-frequency" label={uiText("执行频率")} value={frequency}
                      options={FREQUENCIES.map(({ value, label }) => ({ value, label: uiText(label) }))}
                      onChange={setFrequency} disabled={busy} />
                    {frequency === "once" ?
                      <label class="wt-modal-field"><span>{uiText("执行时间")} ({localTz})</span>
                        <input type="datetime-local" required class="wt-modal-input" value={runAt} disabled={busy}
                          onInput={(e) => setRunAt(e.currentTarget.value)} />
                      </label> : frequency === "custom" ?
                      <label class="wt-modal-field"><span>{uiText("5 段 Cron 表达式")}</span>
                        <input required class="wt-modal-input" value={cron} disabled={busy} onInput={(e) => setCron(e.currentTarget.value)} />
                      </label> : frequency === "hourly" ? null :
                      <label class="wt-modal-field"><span>{uiText("执行时间")}</span>
                        <input type="time" required class="wt-modal-input" value={time} disabled={busy}
                          onInput={(e) => setTime(e.currentTarget.value)} />
                      </label>}
                    {frequency === "weekly" ? <TaskSelect id="task-weekday" label={uiText("重复日期")} value={weekday}
                      options={WEEKDAYS.map((day, index) => ({ value: String(index), label: uiText(day) }))}
                      onChange={setWeekday} disabled={busy} /> : null}
                  </div>
                </fieldset>
                <fieldset class="auto-form-group">
                  <legend>{uiText("执行配置")}</legend>
                  <div class="auto-form-grid">
                    <TaskSelect id="task-model" label={uiText("执行模型")} value={model ? modelKey(model) : ""}
                      options={selectableModels} disabled={busy || (!modelConfig && !modelLoadFailed)}
                      help={{
                        label: uiText("为什么不能选择 Qoder ACP？"),
                        text: uiText("Qoder ACP 在独立进程中运行工具，部分操作由 Qoder 自行放行。Pi Studio 无法为这些操作强制实施只读或限制写入范围，因此 Qoder ACP 暂不可用于定时任务。普通会话仍可使用。")
                      }}
                      onChange={(key) => {
                        const item = modelOptions.find((candidate) => modelKey(candidate) === key);
                        setModel(item ? { provider: item.provider, id: item.id } : undefined);
                        setThinkingLevel("");
                      }} />
                    <TaskSelect id="task-thinking" label={uiText("思考强度")} value={thinkingLevel}
                      options={thinkingOptions} onChange={setThinkingLevel} disabled={busy || thinkingOptions.length === 1} />
                    <TaskSelect id="task-project" label={uiText("项目（可选）")} value={projectId} disabled={busy}
                      options={[{ value: "", label: uiText("独立任务") },
                        ...projects.map((project) => ({ value: project.projectId, label: project.name }))]}
                      onChange={(value) => {
                        setProjectId(value);
                        if (!value) setMode("read-only");
                      }} />
                    {projectId ? <TaskSelect id="task-environment" label={uiText("执行环境")} value={mode} disabled={busy}
                      options={[{ value: "read-only", label: uiText("只读项目") },
                        { value: "isolated-worktree", label: uiText("隔离 Worktree") }]}
                      onChange={setMode} /> : null}
                  </div>
                  {defaultBlocked ? <p class="auto-field-note" role="status">
                    {uiText("Pi 默认模型无法执行无人值守任务，请在此选择其他模型。")}
                  </p> : modelLoadFailed ? <p class="auto-field-note" role="status">
                    {uiText("暂时无法加载模型列表。可重新打开表单重试。")}
                  </p> : null}
                </fieldset>
                <details class="auto-advanced">
                  <summary>{uiText("高级设置")}</summary>
                  <div class="auto-form-grid">
                    {frequency !== "once" ? <label class="wt-modal-field"><span>{uiText("时区")}</span>
                      <input required class="wt-modal-input" value={timezone} disabled={busy} onInput={(e) => setTimezone(e.currentTarget.value)} />
                    </label> : null}
                    {frequency !== "once" ? <TaskSelect id="task-misfire" label={uiText("错过时间后")}
                      value={misfirePolicy} disabled={busy} onChange={setMisfirePolicy}
                      options={[{ value: "skip", label: uiText("跳过错过的执行") },
                        { value: "run-once", label: uiText("补跑一次") }]} /> : null}
                    <label class="wt-modal-field"><span>{uiText("单次超时上限（秒，30–1800）")}</span>
                      <input type="number" class="wt-modal-input" min={30} max={1800} value={maxDurationSec}
                        disabled={busy} onInput={(e) => setMaxDurationSec(e.currentTarget.valueAsNumber)} />
                    </label>
                    <label class="wt-modal-field"><span>{uiText("子 Agent 数量上限（0–3）")}</span>
                      <input type="number" class="wt-modal-input" min={0} max={3} value={maxSubagents}
                        disabled={busy} onInput={(e) => setMaxSubagents(e.currentTarget.valueAsNumber)} />
                    </label>
                    <label class="wt-modal-field"><span>{uiText("单次费用上限（USD）")}</span>
                      <input type="number" class="wt-modal-input" min={0} max={50} step={0.05} value={maxCostUsd}
                        disabled={busy} onInput={(e) => setMaxCostUsd(e.currentTarget.valueAsNumber)} />
                    </label>
                  </div>
                  <p>{uiText("后台服务运行时才会执行任务。项目写入只在隔离 Worktree 中进行，需要交互确认的操作会自动取消。")}</p>
                </details>
                <div class="auto-form-actions">
                  <button type="button" class="ui-btn ui-btn-ghost" disabled={busy} onClick={() => setForm(null)}>{uiText("取消")}</button>
                  <button type="submit" class="ui-btn ui-btn-primary" disabled={busy || !name.trim() || !prompt.trim() || defaultBlocked}>
                    {uiText("保存定时任务")}
                  </button>
                </div>
              </form>
            ) : null}

            {!overview?.automations.length ? (!form && !loading ? (
              <section class="auto-empty">
                <div class="auto-empty-mark"><ClockIcon size={24} /></div>
                <h2>{uiText("从一个常做的任务开始")}</h2>
                <div class="auto-examples">
                  {TASK_EXAMPLES.map((example) => <button key={example.name} type="button" onClick={() => openForm(undefined, example)}>
                    <strong>{uiText(example.name)}</strong>
                    <span>{uiText(example.prompt)}</span>
                  </button>)}
                </div>
              </section>
            ) : null) : (
              <div class="auto-list">
                {overview.automations.map((auto) => (
                  <div key={auto.id} class="auto-item">
                    <div class="auto-item-main">
                      <div class="auto-item-top">
                        <strong>{auto.name}</strong>
                        <span class="auto-mode-tag">
                          {auto.mode === "read-only" ? uiText("只读") : uiText("隔离 Worktree")}
                        </span>
                        <span class="auto-cron-tag">{scheduleLabel(auto)}</span>
                        {auto.lastRunStatus ? (
                          <span class={`auto-status-pill is-${auto.lastRunStatus}`}>
                            {statusLabel(auto.lastRunStatus)}
                          </span>
                        ) : null}
                      </div>
                      <div class="auto-item-sub">
                        <span>{projectNameById.get(auto.projectId) || auto.projectId || uiText("独立任务")}</span>
                        <span>{auto.timezone}</span>
                        <span>{auto.model ? models.find((item) => modelKey(item) === modelKey(auto.model!))?.name ?? auto.model.id : uiText("Pi 默认模型")}</span>
                        <span>{uiText("上次运行：{0}", formatTime(auto.lastRunAt))}</span>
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
                        {uiText("立即运行")}
                      </button>
                      <button type="button" class="btn-ghost-sm" disabled={busy} onClick={() => openForm(auto)}>{uiText("编辑")}</button>
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        disabled={busy || (!auto.enabled && auto.runAt !== undefined && auto.runAt <= Date.now())}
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
        ) : !overview || overview.runs.length === 0 ? (
          <section class="auto-runs-empty">
            <div class="auto-empty-mark"><ClockIcon size={22} /></div>
            <h2>{uiText("暂无运行记录")}</h2>
            <p>{uiText("定时任务按计划触发或手动运行后，每次执行结果都会保存在这里。")}</p>
            <div class="auto-runs-empty-actions">
              {overview && overview.automations.length > 0 ? (
                <button type="button" class="ui-btn ui-btn-secondary" onClick={() => onNavigate("schedules")}>
                  {uiText("查看任务列表")}
                </button>
              ) : (
                <button type="button" class="ui-btn ui-btn-primary" disabled={busy} onClick={() => openForm()}>
                  <PlusIcon size={14} />{uiText("新建任务")}
                </button>
              )}
            </div>
          </section>
        ) : (
          <div class="auto-runs-layout">
            <div class="auto-runs-sidebar">
              {overview.runs.map((run) => (
                <button
                  key={run.runId}
                  type="button"
                  aria-current={selectedRun?.runId === run.runId ? "true" : undefined}
                  class={`auto-run-row${selectedRun?.runId === run.runId ? " is-active" : ""}`}
                  onClick={() => onNavigate("runs", run.runId)}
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
              ))}
            </div>

            <div class="auto-run-detail">
              {selectedRun ? (
                <>
                  <div class="auto-run-detail-head">
                    <div>
                      <strong>{selectedRun.automationName}</strong>
                      <div class="auto-item-sub">
                        <span>
                          {formatTime(selectedRun.startedAt)}
                          {selectedRun.endedAt ? ` – ${formatTime(selectedRun.endedAt)}` : ""}
                        </span>
                        {selectedRun.provider && selectedRun.modelId ? <span>{selectedRun.provider}/{selectedRun.modelId}</span> : null}
                        {selectedRun.thinkingLevel ? <span>{thinkingLevelText(selectedRun.thinkingLevel)}</span> : null}
                        {selectedRun.worktreeBranch ? <span>Worktree {selectedRun.worktreeBranch}</span> : null}
                        {selectedRun.deniedDialogsCount > 0 ? <span>{uiText("自动拒绝审批 {0} 次", selectedRun.deniedDialogsCount)}</span> : null}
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
                    <div class="auto-run-detail-empty">{uiText("任务正在后台运行，可以稍后回来查看结果。")}</div>
                  ) : (
                    <div class="auto-run-detail-empty">{uiText("本次运行没有结果。")}</div>
                  )}
                </>
              ) : (
                <div class="auto-run-detail-empty">{uiText("选择一条运行记录查看结果。")}</div>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
