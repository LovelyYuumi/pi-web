import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import type {
  BuiltinHookTemplateView,
  ConfigScope,
  HookConfigDocument,
  HookEventName,
  HookHandlerType,
  HookOnErrorPolicy,
  HookRuleEntry,
  HooksOverviewPayload,
  ResolvedHookRuleView
} from "@shared/types";
import { fetchHooksOverview, saveHooksConfigApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { PlusIcon, RefreshIcon, ShieldIcon, SparklesIcon, TrashIcon, WarningIcon } from "../Icons";
import { ConfigBlock, ConfigGroup } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

const HOOKS_WATCH_RESOURCES = ["hooks", "trust", "settings"] as const;

interface HooksPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  onNotify: NotifyFn;
  onOpenTrust?: () => void;
}

const EVENT_LABELS: Record<HookEventName, string> = {
  SessionStart: "会话启动 (SessionStart)",
  UserPromptSubmit: "提交提问前 (UserPromptSubmit)",
  PreToolUse: "工具执行前 (PreToolUse)",
  PostToolUse: "工具执行后 (PostToolUse)",
  PreGoalComplete: "目标验收前 (PreGoalComplete)",
  TaskCompleted: "目标完成后 (TaskCompleted)",
  WorktreeCreate: "创建 Worktree 后 (WorktreeCreate)",
  Stop: "任务结束时 (Stop)"
};

function rulesToDocument(rules: readonly ResolvedHookRuleView[]): HookConfigDocument {
  const hooks: HookConfigDocument["hooks"] = {};
  for (const r of rules) {
    const list = hooks[r.event] ?? (hooks[r.event] = []);
    const entry: HookRuleEntry = {
      id: r.id,
      name: r.name,
      type: r.type,
      ...(r.type === "command" ? { command: r.command } : { instructions: r.instructions }),
      ...(r.matcher ? { matcher: r.matcher } : {}),
      ...(r.pathGlob ? { pathGlob: r.pathGlob } : {}),
      timeoutMs: r.timeoutMs,
      onError: r.onError,
      enabled: r.enabled
    };
    list.push(entry);
  }
  return { hooks };
}

export function HooksPanel({
  active = true,
  configRevision = 0,
  lastConfigResource,
  scope,
  project,
  onNotify,
  onOpenTrust
}: HooksPanelProps) {
  const [overview, setOverview] = useState<HooksOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  // New hook form state
  const [newEvent, setNewEvent] = useState<HookEventName>("PostToolUse");
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<HookHandlerType>("command");
  const [newCommand, setNewCommand] = useState("");
  const [newInstructions, setNewInstructions] = useState("");
  const [newMatcher, setNewMatcher] = useState("");
  const [newPathGlob, setNewPathGlob] = useState("");
  const [newTimeoutSec, setNewTimeoutSec] = useState("15");
  const [newOnError, setNewOnError] = useState<HookOnErrorPolicy>("fail-open");

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const data = await fetchHooksOverview(project?.projectId);
      setOverview(data);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取 Hooks 配置失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const { hasExternalUpdate, dismissExternalUpdate, acceptExternalUpdate } = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: HOOKS_WATCH_RESOURCES,
    isDirty: false,
    onReload: load
  });

  const effectiveScope: ConfigScope = scope === "project" && project ? "project" : "global";
  const scopedRules = useMemo<ResolvedHookRuleView[]>(() => {
    if (!overview) return [];
    return effectiveScope === "project" ? overview.projectHooks : overview.globalHooks;
  }, [overview, effectiveScope]);

  const persistRules = async (nextRules: ResolvedHookRuleView[], successMsg: string) => {
    setSaving(true);
    setErrMsg("");
    try {
      const updated = await saveHooksConfigApi({
        scope: effectiveScope,
        projectId: project?.projectId,
        document: rulesToDocument(nextRules)
      });
      setOverview(updated);
      onNotify(successMsg, "saved");
    } catch (err) {
      const msg = err instanceof Error ? err.message : uiText("保存 Hooks 配置失败");
      setErrMsg(msg);
      onNotify(msg, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleApplyTemplate = (tpl: BuiltinHookTemplateView) => {
    if (scopedRules.some((r) => r.id === tpl.rule.id)) {
      onNotify(uiText("当前作用域已添加该模板"), "info");
      return;
    }
    const added: ResolvedHookRuleView = {
      id: tpl.rule.id,
      name: tpl.rule.name,
      event: tpl.event,
      source: effectiveScope === "project" ? "project" : "global",
      filePath: effectiveScope === "project" ? (overview?.projectPath ?? "") : (overview?.globalPath ?? ""),
      type: tpl.rule.type,
      ...(tpl.rule.command ? { command: tpl.rule.command } : {}),
      ...(tpl.rule.instructions ? { instructions: tpl.rule.instructions } : {}),
      ...(tpl.rule.matcher ? { matcher: tpl.rule.matcher } : {}),
      ...(tpl.rule.pathGlob ? { pathGlob: tpl.rule.pathGlob } : {}),
      timeoutMs: tpl.rule.timeoutMs,
      onError: tpl.rule.onError,
      enabled: true
    };
    void persistRules([...scopedRules, added], uiText("已启用 Hook 模板：{0}", uiText(tpl.title)));
  };

  const handleToggleRule = (ruleId: string, event: HookEventName) => {
    const next = scopedRules.map((r) => (r.id === ruleId && r.event === event ? { ...r, enabled: !r.enabled } : r));
    void persistRules(next, uiText("已更新 Hook 启用状态"));
  };

  const handleDeleteRule = (ruleId: string, event: HookEventName) => {
    const next = scopedRules.filter((r) => !(r.id === ruleId && r.event === event));
    void persistRules(next, uiText("已删除 Hook 规则"));
  };

  const handleAddRule = (e: Event) => {
    e.preventDefault();
    const cmd = newCommand.trim();
    const instr = newInstructions.trim();
    if (newType === "command" && !cmd) {
      setErrMsg(uiText("请填写要执行的 Shell 命令"));
      return;
    }
    if (newType === "classifier" && !instr) {
      setErrMsg(uiText("请填写分类器判定指令"));
      return;
    }
    const timeoutSecNum = Number(newTimeoutSec);
    const timeoutMs = Number.isFinite(timeoutSecNum) && timeoutSecNum > 0
      ? Math.max(1_000, Math.min(120_000, Math.round(timeoutSecNum * 1000)))
      : 15_000;
    const id = `hook-${Date.now().toString(36)}`;
    const added: ResolvedHookRuleView = {
      id,
      name: newName.trim() || (newType === "command" ? cmd.slice(0, 40) : instr.slice(0, 40)),
      event: newEvent,
      source: effectiveScope === "project" ? "project" : "global",
      filePath: effectiveScope === "project" ? (overview?.projectPath ?? "") : (overview?.globalPath ?? ""),
      type: newType,
      ...(newType === "command" ? { command: cmd } : { instructions: instr }),
      ...(newMatcher.trim() ? { matcher: newMatcher.trim() } : {}),
      ...(newPathGlob.trim() ? { pathGlob: newPathGlob.trim() } : {}),
      timeoutMs,
      onError: newOnError,
      enabled: true
    };
    void persistRules([...scopedRules, added], uiText("已添加 Hook 规则")).then(() => {
      setNewName("");
      setNewCommand("");
      setNewInstructions("");
      setNewMatcher("");
      setNewPathGlob("");
    });
  };

  return (
    <div class="cfg-panel-inner">
      <ExternalUpdateBanner
        visible={hasExternalUpdate}
        onReload={acceptExternalUpdate}
        onDismiss={dismissExternalUpdate}
      />

      {overview && overview.pendingTrustCount > 0 && !overview.projectTrusted ? (
        <div class="cfg-callout cfg-callout-warn" style={{ marginBottom: "14px" }}>
          <WarningIcon size={16} />
          <div style={{ flex: 1 }}>
            <strong>{uiText("检测到 {0} 条待授权的项目级 Hook", overview.pendingTrustCount)}</strong>
            <div style={{ fontSize: "12px", marginTop: "2px" }}>
              {uiText("出于安全门禁，未在「项目信任」中批准的项目 .pi/hooks.json 与 .claude/settings.json 不会自动执行。")}
            </div>
          </div>
          {onOpenTrust ? (
            <button type="button" class="btn-secondary btn-sm" onClick={onOpenTrust}>
              <ShieldIcon size={13} /> {uiText("前往项目信任")}
            </button>
          ) : null}
        </div>
      ) : null}

      {errMsg ? <div class="cfg-error-banner">{errMsg}</div> : null}

      <ConfigGroup
        icon={SparklesIcon}
        title={uiText("快捷工程门禁模板")}
        description={uiText("一键将常用确定性门禁添加到当前作用域（{0}）。退出码 0 放行，退出码 2 硬阻断并将 stderr 反馈给模型。", effectiveScope === "project" ? ".pi/hooks.json" : "~/.pi/agent/pi-studio/hooks.json")}
        actions={
          <button type="button" class="btn-ghost btn-sm" onClick={() => void load()} disabled={loading}>
            <RefreshIcon size={13} /> {uiText("刷新")}
          </button>
        }
      >
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "10px" }}>
          {(overview?.templates ?? []).map((tpl) => {
            const installed = scopedRules.some((r) => r.id === tpl.rule.id);
            return (
              <div
                key={tpl.templateId}
                style={{
                  border: "1px solid var(--border-color)",
                  borderRadius: "10px",
                  padding: "10px 12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  background: "var(--bg-surface)"
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <strong style={{ fontSize: "13px" }}>{uiText(tpl.title)}</strong>
                  <span class="cfg-badge">{tpl.event}</span>
                </div>
                <p style={{ margin: 0, fontSize: "12px", color: "var(--text-muted)", lineHeight: 1.45 }}>
                  {uiText(tpl.description)}
                </p>
                <div style={{ marginTop: "auto", paddingTop: "4px" }}>
                  <button
                    type="button"
                    class={installed ? "btn-ghost btn-sm" : "btn-secondary btn-sm"}
                    disabled={saving || installed}
                    onClick={() => handleApplyTemplate(tpl)}
                  >
                    <PlusIcon size={12} /> {installed ? uiText("已添加到当前作用域") : uiText("启用模板")}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </ConfigGroup>

      <ConfigGroup
        icon={ShieldIcon}
        title={uiText("当前作用域已配置 Hooks（{0}）", scopedRules.length)}
        description={
          effectiveScope === "project"
            ? uiText("保存于项目根目录 .pi/hooks.json（需项目受信任才生效）。")
            : uiText("保存于全局 ~/.pi/agent/pi-studio/hooks.json（对所有项目生效）。")
        }
      >
        {scopedRules.length === 0 ? (
          <div style={{ fontSize: "12px", color: "var(--text-muted)", padding: "8px 0" }}>
            {uiText("尚未配置任何 Hook；可从上方一键启用模板，或在下方自定义添加。")}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {scopedRules.map((rule) => (
              <div
                key={`${rule.event}-${rule.id}`}
                style={{
                  border: "1px solid var(--border-color)",
                  borderRadius: "10px",
                  padding: "10px 12px",
                  display: "flex",
                  alignItems: "flex-start",
                  gap: "10px",
                  opacity: rule.enabled ? 1 : 0.58,
                  background: "var(--bg-surface)"
                }}
              >
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  disabled={saving}
                  aria-label={rule.name}
                  onChange={() => handleToggleRule(rule.id, rule.event)}
                  style={{ marginTop: "3px" }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
                    <strong style={{ fontSize: "13px" }}>{rule.name}</strong>
                    <span class="cfg-badge">{rule.event}</span>
                    <span class="cfg-badge">{rule.type}</span>
                    <span class="cfg-badge">{rule.onError}</span>
                    {rule.matcher ? <span class="cfg-badge">matcher: {rule.matcher}</span> : null}
                    {rule.pathGlob ? <span class="cfg-badge">glob: {rule.pathGlob}</span> : null}
                  </div>
                  <code
                    style={{
                      display: "block",
                      marginTop: "6px",
                      fontSize: "11px",
                      color: "var(--text-muted)",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-all"
                    }}
                  >
                    {rule.type === "command" ? rule.command : rule.instructions}
                  </code>
                </div>
                <button
                  type="button"
                  class="btn-ghost btn-sm"
                  disabled={saving}
                  aria-label={uiText("删除")}
                  onClick={() => handleDeleteRule(rule.id, rule.event)}
                >
                  <TrashIcon size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
      </ConfigGroup>

      <ConfigBlock icon={PlusIcon} title={uiText("新增自定义 Hook")}>
        <form onSubmit={handleAddRule} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px" }}>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>{uiText("触发事件")}</span>
              <select
                class="cfg-input"
                value={newEvent}
                onChange={(e) => setNewEvent((e.target as HTMLSelectElement).value as HookEventName)}
              >
                {(overview?.events ?? Object.keys(EVENT_LABELS) as HookEventName[]).map((ev) => (
                  <option key={ev} value={ev}>{uiText(EVENT_LABELS[ev] ?? ev)}</option>
                ))}
              </select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>{uiText("规则名称")}</span>
              <input
                class="cfg-input"
                type="text"
                value={newName}
                placeholder={uiText("例如：ESLint 自动校验")}
                onInput={(e) => setNewName((e.target as HTMLInputElement).value)}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>{uiText("执行类型")}</span>
              <select
                class="cfg-input"
                value={newType}
                onChange={(e) => setNewType((e.target as HTMLSelectElement).value as HookHandlerType)}
              >
                <option value="command">{uiText("本地命令 (command)")}</option>
                <option value="classifier">{uiText("分类器判定 (classifier)")}</option>
              </select>
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>{uiText("异常策略")}</span>
              <select
                class="cfg-input"
                value={newOnError}
                onChange={(e) => setNewOnError((e.target as HTMLSelectElement).value as HookOnErrorPolicy)}
              >
                <option value="fail-open">{uiText("fail-open（脚本异常时放行）")}</option>
                <option value="fail-closed">{uiText("fail-closed（脚本异常时阻断）")}</option>
              </select>
            </label>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px" }}>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>{uiText("工具匹配 (matcher · 可选)")}</span>
              <input
                class="cfg-input"
                type="text"
                value={newMatcher}
                placeholder="edit|write"
                onInput={(e) => setNewMatcher((e.target as HTMLInputElement).value)}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>{uiText("路径通配 (pathGlob · 可选)")}</span>
              <input
                class="cfg-input"
                type="text"
                value={newPathGlob}
                placeholder="**/*.{ts,tsx}"
                onInput={(e) => setNewPathGlob((e.target as HTMLInputElement).value)}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>{uiText("超时（秒）")}</span>
              <input
                class="cfg-input"
                type="number"
                min={1}
                max={120}
                value={newTimeoutSec}
                onInput={(e) => setNewTimeoutSec((e.target as HTMLInputElement).value)}
              />
            </label>
          </div>

          {newType === "command" ? (
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>{uiText("Shell 命令（stdin 接收 JSON 事件，exit 2 阻断并反馈 stderr）")}</span>
              <textarea
                class="cfg-input"
                rows={2}
                value={newCommand}
                placeholder='npx tsc --noEmit || exit 2'
                onInput={(e) => setNewCommand((e.target as HTMLTextAreaElement).value)}
              />
            </label>
          ) : (
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>{uiText("分类器判定规则（调用 Pi classifier 模型判定 allow / block）")}</span>
              <textarea
                class="cfg-input"
                rows={2}
                value={newInstructions}
                placeholder={uiText("例如：检查此次修改是否违反了仅限文档改动的约束。")}
                onInput={(e) => setNewInstructions((e.target as HTMLTextAreaElement).value)}
              />
            </label>
          )}

          <div>
            <button type="submit" class="btn-primary btn-sm" disabled={saving}>
              <PlusIcon size={13} /> {uiText("添加并保存")}
            </button>
          </div>
        </form>
      </ConfigBlock>

      {overview && overview.claudeHooks.length > 0 ? (
        <ConfigGroup
          icon={ShieldIcon}
          title={uiText("兼容发现的 Claude Code Hooks（只读 · {0}）", overview.claudeHooks.length)}
          description={uiText("从项目 .claude/settings.json / settings.local.json 自动发现；受项目信任门禁保护，Pi Studio 不会修改这些文件。")}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {overview.claudeHooks.map((rule) => (
              <div
                key={`claude-${rule.event}-${rule.id}`}
                style={{
                  border: "1px dashed var(--border-color)",
                  borderRadius: "8px",
                  padding: "8px 10px",
                  fontSize: "12px"
                }}
              >
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                  <strong>{rule.name}</strong>
                  <span class="cfg-badge">{rule.event}</span>
                  <span class="cfg-badge">{rule.source}</span>
                  {rule.matcher ? <span class="cfg-badge">{rule.matcher}</span> : null}
                </div>
                {rule.command ? (
                  <code style={{ display: "block", marginTop: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
                    {rule.command}
                  </code>
                ) : null}
              </div>
            ))}
          </div>
        </ConfigGroup>
      ) : null}
    </div>
  );
}
