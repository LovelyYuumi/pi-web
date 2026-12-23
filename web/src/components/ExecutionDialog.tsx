import { useEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import { STRATEGIES, type ExecutionView, type Strategy } from "@shared/execution";
import { modelKey } from "@shared/model-scope";
import type { SafeModelInfo } from "@shared/types";
import { apiFetch } from "../lib/api";
import { uiText } from "../lib/i18n";
import { BoltIcon, CheckIcon, CloseIcon, GaugeIcon, SlidersIcon } from "./Icons";

export function strategyLabel(mode: Strategy) {
  return mode === "economy" ? uiText("省钱") : mode === "speed" ? uiText("极速") : uiText("智能均衡");
}

const modeIcons = { balanced: GaugeIcon, economy: SlidersIcon, speed: BoltIcon };

export function ExecutionDialog({ initial, models, sessionKey, onClose }: {
  initial: ExecutionView; models: SafeModelInfo[]; sessionKey: string; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [settings, set] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const api = "/api/sessions/" + encodeURIComponent(sessionKey) + "/execution";
  const update = (change: Partial<ExecutionView>) => set(s => ({ ...s, ...change }));
  const pool = settings.pool;
  const candidates = models.filter(m => m.supportsPiToolGuard);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const abort = new AbortController();
    void apiFetch<ExecutionView>(api, { signal: abort.signal }).then(view => {
      if (!abort.signal.aborted) update({ spentUsd: view.spentUsd, reservedUsd: view.reservedUsd, unknown: view.unknown });
    }).catch(() => {});
    return () => { abort.abort(); dialog.close(); };
  }, [api]);

  async function save() {
    setBusy(true);
    try {
      await apiFetch<ExecutionView>(api, { method: "PUT", body: JSON.stringify(settings) });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : uiText("保存失败"));
    } finally { setBusy(false); }
  }

  function toggle(key: string) {
    const next = pool.includes(key) ? pool.filter(k => k !== key) : [...pool, key];
    update({ pool: next, locked: settings.locked && next.includes(settings.locked) ? settings.locked : null });
  }

  const missing = pool.filter(k => !candidates.some(m => modelKey(m) === k));
  const visible = candidates.filter(m => (m.name + " " + modelKey(m)).toLowerCase().includes(query.trim().toLowerCase()));
  return createPortal(
    <dialog class="execution-dialog" ref={ref} aria-labelledby="execution-title" onCancel={onClose}>
      <form onSubmit={event => { event.preventDefault(); if (!busy) void save(); }}>
        <header>
          <h2 id="execution-title">{uiText("执行策略")}</h2>
          <button type="button" class="ui-btn ui-btn-ghost" onClick={onClose} aria-label={uiText("关闭")}><CloseIcon /></button>
        </header>
        <div class="exec-content">
          <div class="exec-modes" role="group" aria-label={uiText("执行策略")}>
            {STRATEGIES.map(mode => {
              const Icon = modeIcons[mode];
              return <button type="button" key={mode} aria-pressed={settings.mode === mode} onClick={() => update({ mode })}>
                <Icon size={15} />{strategyLabel(mode)}
              </button>;
            })}
          </div>
          <p>{settings.mode === "economy" ? uiText("优先减少预计费用，复杂任务仍保留推理能力。") :
            settings.mode === "speed" ? uiText("参考近期每次模型响应的平均耗时，不计本地工具耗时。样本不足时优先沿用当前模型。") :
            uiText("短问题优先低成本模型，连续工作优先留在当前模型。普通任务在换模后仍明显更便宜时才考虑切换。")}</p>
          {pool.length > 0 && <p>{uiText("换模型可能降低缓存命中率。选模会参考近期缓存，预算按无折扣预留。")}</p>}
          <div class="exec-heading"><strong>{uiText("授权模型池")}</strong>
            <span>{uiText("已选 {0} 个", pool.length)}</span>
            {pool.length > 0 && <button type="button" class="exec-link" onClick={() => update({pool: [], locked: null})}>{uiText("清空")}</button>}
          </div>
          <p>{uiText("仅勾选可以接收项目内容的模型。授权池适用于本机所有项目，留空使用手动选模。")}</p>
          {candidates.length > 5 && <input type="search" aria-label={uiText("搜索模型")} placeholder={uiText("搜索模型")} value={query}
            onInput={e => setQuery(e.currentTarget.value)} />}
          <div class="exec-pool">
            {missing.map(key => <label class="exec-choice" key={key}>
              <input type="checkbox" checked onChange={() => toggle(key)} />{key} · {uiText("不可用")}
            </label>)}
            {visible.map(m => {
              const key = modelKey(m);
              return <label class="exec-choice" key={key}>
                <input type="checkbox" checked={pool.includes(key)} onChange={() => toggle(key)} />
                <span>{m.name}<small>{key}</small></span>
                <small>{m.contextWindow ? Math.round(m.contextWindow/1000) + "K" : ""}</small>
              </label>;
            })}
            {!visible.length && <p>{uiText("没有可自动调度的匹配模型。")}</p>}
          </div>
          {!!pool.length && <>
            <label class="exec-row">{uiText("当前会话")}
              <select value={settings.locked ?? ""} onChange={e => update({locked: e.currentTarget.value || null})}>
                <option value="">{uiText("自动选择")}</option>
                {pool.map(key => <option key={key} value={key}>{uiText("锁定 {0}",key)}</option>)}
              </select>
            </label>
            <div class="exec-heading"><strong>{uiText("付费与预算")}</strong><span>{uiText("今日预估 ${0}", settings.spentUsd.toFixed(4))}</span></div>
            <label class="exec-row">{uiText("预算内允许自动付费")}
              <input type="checkbox" checked={settings.allowPaid} onChange={e => update({allowPaid:e.currentTarget.checked})}/>
            </label>
            <div class="exec-budgets">
              {(["taskUsd","dailyUsd"] as const).map(key => <label key={key}>
                {key === "taskUsd" ? uiText("单次任务（USD）") : uiText("每日（USD）")}
                <input type="number" min="0.000001" max="1000000" step="any" value={settings[key] ?? ""} placeholder={uiText("不设限")}
                  onInput={e => update({ [key]: e.currentTarget.value === "" ? null : e.currentTarget.valueAsNumber })} />
              </label>)}
            </div>
            <p>{uiText("仅统计开启调度后的调用。费用未知时本次任务确认一次。预算按预估检查，已发送的请求和重试可能超出预算。")}</p>
            {(settings.reservedUsd > 0 || settings.unknown > 0) && <p>{uiText("在途预留 ${0} · 未知费用 {1} 次",settings.reservedUsd.toFixed(4),settings.unknown)}</p>}
          </>}
          <div class="exec-heading"><strong>{uiText("减少重复输入")}</strong><span>{uiText("下一次任务生效")}</span></div>
          <label class="exec-row">{uiText("启用 Codemode 脚本编排")}
            <input type="checkbox" checked={settings.enableCodemode ?? true} onChange={e => update({enableCodemode:e.currentTarget.checked})}/>
          </label>
          <p>{uiText("允许模型在 QuickJS 沙箱脚本中并发调用多个工具并本地过滤长输出；只读模式自动停用，内层工具调用均受权限护栏校验。")}</p>
          <label class="exec-row">{uiText("复用相同文件内容")}
            <input type="checkbox" checked={settings.reuseFileReads} onChange={e => update({reuseFileReads:e.currentTarget.checked})}/>
          </label>
          <p>{uiText("每次都读取文件。重复的长段落可引用上次读取的相同行，保留新增和变更内容。")}</p>
          <label class="exec-row">{uiText("精简重复工具日志")}
            <input type="checkbox" checked={settings.foldToolLogs} onChange={e => update({foldToolLogs:e.currentTarget.checked})}/>
          </label>
          <p>{uiText("合并构建和测试日志中连续重复的行，保留原始工具记录。")}</p>
          {!pool.length && <><label class="exec-row">{uiText("本地生成会话标题")}
            <input type="checkbox" checked={settings.localTitles} onChange={e => update({localTitles:e.currentTarget.checked})}/>
          </label>
          <p>{uiText("从首条消息提取标题，省去额外的模型调用。启用调度时自动开启。")}</p></> }
          {error && <p role="alert">{error}</p>}
        </div>
        <footer><span>{pool.length ? strategyLabel(settings.mode) : uiText("手动选模")}</span>
          <button class="ui-btn ui-btn-ghost" type="button" onClick={onClose}>{uiText("取消")}</button>
          <button class="ui-btn ui-btn-primary" disabled={busy || !!missing.length} type="submit"><CheckIcon />{uiText("保存")}</button>
        </footer>
      </form>
    </dialog>, document.body);
}
