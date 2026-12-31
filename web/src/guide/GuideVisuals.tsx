import { useEffect, useState } from "preact/hooks";
import type { Language } from "../lib/i18n";
import { PALETTES, type PaletteId } from "../lib/appearance";
import type { GuideContent, HeroStageMode } from "./content";
import { CheckIcon, GlobeIcon, MonitorIcon, ShieldIcon, SparklesIcon, BarChartIcon } from "../components/Icons";

const HERO_MODES: HeroStageMode[] = ["magpie", "plan", "controls", "usage"];

export function HeroKineticStage({
  copy,
  lang
}: {
  copy: GuideContent["hero"];
  lang: Language;
}) {
  const [mode, setMode] = useState<HeroStageMode>("magpie");
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    const id = window.setInterval(() => {
      setMode((prev) => {
        const idx = HERO_MODES.indexOf(prev);
        return HERO_MODES[(idx + 1) % HERO_MODES.length]!;
      });
    }, 5200);
    return () => window.clearInterval(id);
  }, [paused]);

  const activeCopy = copy.stageModes[mode];

  return (
    <div
      class="gd-stage"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div class="gd-stage-tabs" role="tablist" aria-label={lang === "en" ? "Feature showcase" : "核心能力演示"}>
        {HERO_MODES.map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            class={`gd-stage-tab${mode === m ? " is-active" : ""}`}
            onClick={() => {
              setMode(m);
              setPaused(true);
            }}
          >
            {copy.stageModes[m].label}
          </button>
        ))}
      </div>

      <div class="gd-stage-viewport" key={mode}>
        <div class="gd-stage-head">
          <div class="gd-stage-live-row">
            <span class="gd-stage-live-pill">
              <span class="gd-stage-pulse-dot" aria-hidden="true" />
              <span>Pi Studio · Local</span>
            </span>
            <span class="gd-stage-live-addr">127.0.0.1:4721</span>
          </div>
          <h3>{activeCopy.title}</h3>
          <p>{activeCopy.caption}</p>
        </div>

        {mode === "magpie" ? (
          <div class="gd-sim-magpie">
            <div class="gd-sim-pipeline">
              <div class="gd-sim-node is-primary">
                <span class="gd-sim-node-k">Pi Studio</span>
                <span class="gd-sim-node-v">:4721</span>
              </div>
              <div class="gd-sim-beam" aria-hidden="true">
                <span class="gd-sim-pulse" />
              </div>
              <div class="gd-sim-node is-accent">
                <span class="gd-sim-node-k">Magpie Tray</span>
                <span class="gd-sim-node-v">:3425</span>
              </div>
              <div class="gd-sim-beam" aria-hidden="true">
                <span class="gd-sim-pulse is-delayed" />
              </div>
              <div class="gd-sim-node">
                <span class="gd-sim-node-k">Qoder API</span>
                <span class="gd-sim-node-v">/v1/chat</span>
              </div>
            </div>
            <div class="gd-sim-stream-bar">
              <span class="gd-sim-stream-model">Qwen4-Max · Qoder</span>
              <span class="gd-sim-stream-metrics">256K ctx · OpenAI API</span>
            </div>
            <div class="gd-sim-pills">
              <span class="gd-sim-chip is-jade">
                <SparklesIcon size={12} />
                <span>{lang === "en" ? "Direct streaming TPS" : "直连流式 TPS 计时"}</span>
              </span>
              <span class="gd-sim-chip">
                <CheckIcon size={12} />
                <span>{lang === "en" ? "Silent tray launch" : "托盘静默不挡窗"}</span>
              </span>
              <span class="gd-sim-chip">
                <CheckIcon size={12} />
                <span>{lang === "en" ? "Selective model sync" : "按需勾选同步"}</span>
              </span>
            </div>
          </div>
        ) : mode === "plan" ? (
          <div class="gd-sim-plan">
            <div class="gd-sim-plan-cmd">
              <span class="gd-sim-slash">/plan</span>
              <span>
                {lang === "en"
                  ? "Refactor auth token refresh with tests"
                  : "重构认证令牌刷新流程并补齐测试"}
              </span>
            </div>
            <div class="gd-sim-plan-steps">
              <div class="gd-sim-plan-row is-done">
                <span class="gd-sim-check"><CheckIcon size={11} /></span>
                <span>{lang === "en" ? "Read-only codebase scan locked" : "已锁定只读模式，安全扫描相关文件"}</span>
              </div>
              <div class="gd-sim-plan-row is-done">
                <span class="gd-sim-check"><CheckIcon size={11} /></span>
                <span>{lang === "en" ? "Drafted 3-file change plan & edge cases" : "输出 3 个改动文件清单与边界风险说明"}</span>
              </div>
              <div class="gd-sim-plan-row is-active">
                <span class="gd-sim-ring" />
                <span>{lang === "en" ? "Awaiting your approval to unlock writes" : "等待你点批准后解锁写入并开始落地"}</span>
              </div>
            </div>
          </div>
        ) : mode === "controls" ? (
          <div class="gd-sim-controls">
            <div class="gd-sim-ctrl-card">
              <span class="gd-sim-ctrl-ico"><GlobeIcon size={16} /></span>
              <div>
                <strong>{lang === "en" ? "Browser Bridge" : "浏览器操控"}</strong>
                <span>{lang === "en" ? "Reuses your signed-in Chrome / Edge session" : "复用已登录浏览器标签页自动交互"}</span>
              </div>
              <span class="gd-sim-status">{lang === "en" ? "Ready" : "已就绪"}</span>
            </div>
            <div class="gd-sim-ctrl-card">
              <span class="gd-sim-ctrl-ico"><MonitorIcon size={16} /></span>
              <div>
                <strong>Computer Use</strong>
                <span>{lang === "en" ? "Window vision + scoped mouse & keyboard" : "窗口视觉感知 + 按范围授权键鼠操作"}</span>
              </div>
              <span class="gd-sim-status"><ShieldIcon size={11} /> {lang === "en" ? "Scoped" : "按范围"}</span>
            </div>
          </div>
        ) : (
          <div class="gd-sim-usage">
            <div class="gd-sim-bars" aria-hidden="true">
              {[38, 62, 51, 86, 74, 94, 68, 82].map((h, i) => (
                <div class="gd-sim-bar-col" key={i}>
                  <div
                    class="gd-sim-bar-fill"
                    style={{
                      transform: `scaleY(${h / 100})`,
                      transitionDelay: `${i * 45}ms`
                    }}
                  />
                </div>
              ))}
            </div>
            <div class="gd-sim-usage-foot">
              <span class="gd-sim-chip is-jade">
                <BarChartIcon size={12} />
                <span>{lang === "en" ? "Token trend & cache hit rate" : "Token 趋势 & 缓存命中率"}</span>
              </span>
              <span class="gd-sim-chip">
                <span>{lang === "en" ? "100% local JSONL" : "纯本地会话日志计算"}</span>
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function MagpieFlowDiagram({
  labels
}: {
  labels: GuideContent["connect"]["flowLabels"];
}) {
  return (
    <div class="gd-flow-card">
      <svg class="gd-flow-svg" viewBox="0 0 560 156" role="img" aria-label={labels.gateway}>
        <defs>
          <linearGradient id="gd-beam-grad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stop-color="var(--gd-accent)" stop-opacity="0.2" />
            <stop offset="50%" stop-color="var(--gd-accent-bright)" stop-opacity="1" />
            <stop offset="100%" stop-color="var(--gd-accent)" stop-opacity="0.2" />
          </linearGradient>
        </defs>

        {/* Base connection tracks */}
        <line x1="148" y1="68" x2="210" y2="68" class="gd-svg-track" />
        <line x1="350" y1="68" x2="412" y2="68" class="gd-svg-track" />

        {/* Animated dashed signal beams */}
        <line x1="148" y1="68" x2="210" y2="68" class="gd-svg-beam" stroke="url(#gd-beam-grad)" />
        <line x1="350" y1="68" x2="412" y2="68" class="gd-svg-beam is-phase2" stroke="url(#gd-beam-grad)" />

        {/* Node 1: Pi Studio */}
        <g transform="translate(12, 26)">
          <rect width="136" height="84" rx="14" class="gd-svg-box" />
          <text x="68" y="40" text-anchor="middle" class="gd-svg-title">{labels.studio}</text>
          <text x="68" y="60" text-anchor="middle" class="gd-svg-sub">127.0.0.1:4721</text>
        </g>

        {/* Node 2: Magpie Gateway */}
        <g transform="translate(210, 18)">
          <rect width="140" height="100" rx="16" class="gd-svg-box is-focus" />
          <text x="70" y="44" text-anchor="middle" class="gd-svg-title is-accent">{labels.gateway}</text>
          <text x="70" y="65" text-anchor="middle" class="gd-svg-sub">127.0.0.1:3425</text>
          <text x="70" y="83" text-anchor="middle" class="gd-svg-sub">tray · /v1/*</text>
        </g>

        {/* Node 3: Upstream Vendor */}
        <g transform="translate(412, 26)">
          <rect width="136" height="84" rx="14" class="gd-svg-box" />
          <text x="68" y="40" text-anchor="middle" class="gd-svg-title">{labels.vendor}</text>
          <text x="68" y="60" text-anchor="middle" class="gd-svg-sub">OAuth · Direct API</text>
        </g>
      </svg>

      <div class="gd-flow-meta">{labels.gatewayMeta}</div>
      <div class="gd-flow-benefits">
        {labels.benefits.map((b) => (
          <span key={b} class="gd-benefit-pill">
            <CheckIcon size={12} />
            <span>{b}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

const SAMPLE_CONVO_K = 92;
const CTX_DEMO_PRESETS = [
  { id: "default", label: "default", tokens: 200_000 },
  { id: "64k", label: "64K", tokens: 64_000 },
  { id: "128k", label: "128K", tokens: 128_000 },
  { id: "256k", label: "256K", tokens: 256_000 },
  { id: "512k", label: "512K", tokens: 512_000 },
  { id: "1m", label: "1M", tokens: 1_000_000 }
] as const;

export function ContextWindowSandbox({
  copy,
  lang
}: {
  copy: GuideContent["insights"]["contextCard"];
  lang: Language;
}) {
  const [picked, setPicked] = useState<(typeof CTX_DEMO_PRESETS)[number]["id"]>("256k");
  const current = CTX_DEMO_PRESETS.find((p) => p.id === picked) ?? CTX_DEMO_PRESETS[3];
  const windowK = Math.round(current.tokens / 1000);
  const ratio = Math.min(1, SAMPLE_CONVO_K / windowK);
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);
  const compactK = Math.round(windowK * 0.8);

  const highlights =
    lang === "en"
      ? [
          { title: "Global default cap", desc: "Controls auto-compaction threshold and bottom context meter across models." },
          { title: "Per-model override", desc: "Click any model's context pill in Model Catalog to set a custom K cap." },
          { title: "Conflict-safe auto-save", desc: "Every change saves immediately without needing a manual Save button." }
        ]
      : [
          { title: "全局默认上限", desc: "统一控制各模型的自动压缩阈值与底栏上下文占比显示" },
          { title: "单模型独立覆写", desc: "在模型目录点任意模型的窗口胶囊，可单独指定预设或自定义 K" },
          { title: "免保存自动落盘", desc: "点选即刻保存并内置并发冲突防御，快速切换不丢配置" }
        ];

  return (
    <>
      <div class="gd-ctx-sandbox">
        <div class="gd-ctx-presets" role="radiogroup" aria-label={copy.interactiveLabel}>
          {CTX_DEMO_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={picked === preset.id}
              class={`gd-ctx-pill${picked === preset.id ? " is-active" : ""}`}
              onClick={() => setPicked(preset.id)}
            >
              {preset.id === "default" ? copy.modelDefaultLabel : preset.label}
            </button>
          ))}
        </div>

        <div class="gd-ctx-readout">
          <svg class="gd-ctx-ring" viewBox="0 0 84 84" aria-hidden="true">
            <circle cx="42" cy="42" r={radius} class="gd-ctx-ring-bg" />
            <circle
              cx="42"
              cy="42"
              r={radius}
              class={`gd-ctx-ring-fg${ratio >= 0.8 ? " is-warn" : ""}`}
              stroke-dasharray={circumference}
              stroke-dashoffset={dashOffset}
            />
            <text x="42" y="46" text-anchor="middle" class="gd-ctx-ring-text">
              {Math.round(ratio * 100)}%
            </text>
          </svg>

          <div class="gd-ctx-info">
            <div class="gd-ctx-val">
              {current.id === "default" ? copy.modelDefaultLabel : current.label}
            </div>
            <div class="gd-ctx-sub">
              {lang === "en"
                ? `Sample ${SAMPLE_CONVO_K}K / ${windowK}K · ${copy.compactionLabel} ~${compactK}K`
                : `示例会话 ${SAMPLE_CONVO_K}K / ${windowK}K · ${copy.compactionLabel} ~${compactK}K`}
            </div>
            <p class="gd-ctx-note">{copy.overrideNote}</p>
          </div>
        </div>
      </div>

      <div class="gd-metric-rows">
        {highlights.map((h) => (
          <div key={h.title} class="gd-metric-row">
            <strong>{h.title}</strong>
            <span>{h.desc}</span>
          </div>
        ))}
      </div>
    </>
  );
}

export function UsageBarsShowcase({ previewBadge }: { previewBadge: string }) {
  const columns = [
    { out: 18, inp: 22, cache: 34 },
    { out: 24, inp: 28, cache: 40 },
    { out: 16, inp: 20, cache: 26 },
    { out: 30, inp: 24, cache: 44 },
    { out: 22, inp: 18, cache: 38 },
    { out: 28, inp: 26, cache: 46 },
    { out: 20, inp: 16, cache: 32 }
  ];

  return (
    <div class="gd-usage-visual">
      <div class="gd-usage-visual-top">
        <span class="gd-usage-preview-tag">{previewBadge}</span>
        <div class="gd-usage-legend">
          <span class="gd-lg-item is-cache">Cache</span>
          <span class="gd-lg-item is-inp">Input</span>
          <span class="gd-lg-item is-out">Output</span>
        </div>
      </div>
      <div class="gd-usage-chart" aria-hidden="true">
        {columns.map((col, idx) => (
          <div class="gd-usage-col" key={idx}>
            <div class="gd-usage-stack" style={{ transitionDelay: `${idx * 50}ms` }}>
              <span class="gd-usage-seg is-out" style={{ flexGrow: col.out }} />
              <span class="gd-usage-seg is-inp" style={{ flexGrow: col.inp }} />
              <span class="gd-usage-seg is-cache" style={{ flexGrow: col.cache }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const THEME_LABELS_EN: Record<PaletteId, string> = {
  jade: "Jade",
  blueprint: "Blueprint",
  prism: "Obsidian Prism",
  forge: "Solar Forge",
  aurora: "Aurora Frost",
  astral: "Starlit Vault",
  eclipse: "Crimson Eclipse",
  abyss: "Abyssal Glow",
  sakura: "Sakura Glass",
  xuan: "Sumi Paper",
  fizz: "Citrus Fizz",
  honey: "Honey Morning"
};

const SHOWCASE_TABS = ["diff", "preview", "terminal"] as const;
type ShowcaseTabId = (typeof SHOWCASE_TABS)[number];

export function WorkbenchShowcaseDiagram({
  lang,
  activePalette,
  onSelectPalette,
  isPreviewing = false,
  onApplyPalette
}: {
  lang: Language;
  activePalette: PaletteId;
  onSelectPalette: (palette: PaletteId) => void;
  isPreviewing?: boolean;
  onApplyPalette?: () => void;
}) {
  const [rightTab, setRightTab] = useState<ShowcaseTabId>("diff");
  const isEn = lang === "en";

  const handleTabKeyDown = (e: KeyboardEvent, idx: number) => {
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % SHOWCASE_TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + SHOWCASE_TABS.length) % SHOWCASE_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = SHOWCASE_TABS.length - 1;
    else return;
    e.preventDefault();
    const nextTab = SHOWCASE_TABS[nextIdx]!;
    setRightTab(nextTab);
    const targetBtn = document.getElementById(`gd-wb-tab-${nextTab}`);
    targetBtn?.focus();
  };

  return (
    <div class="gd-wb-mock" role="region" aria-label={isEn ? "Interactive 3-column workbench preview" : "随主题实时换肤的三栏工作台演示"}>
      <div class="gd-wb-chrome">
        <div class="gd-wb-chrome-left">
          <span class="gd-wb-dots" aria-hidden="true"><i /><i /><i /></span>
          <span>Pi Studio</span>
          <span class="gd-wb-crumb">/ pi-web / auth-refactor</span>
        </div>
        <div class="gd-wb-theme-bar" role="group" aria-label={isEn ? "Live theme preview switcher" : "实时主题预览切换"}>
          {PALETTES.map((t) => {
            const swatch = t.swatches.dark ?? t.swatches.light ?? "#0F6E64";
            const label = isEn ? THEME_LABELS_EN[t.id] : t.label;
            const active = activePalette === t.id;
            return (
              <button
                key={t.id}
                type="button"
                class={`gd-wb-theme-pill${active ? " is-active" : ""}`}
                aria-pressed={active}
                onClick={() => onSelectPalette(t.id)}
              >
                <span class="gd-wb-theme-swatch" style={{ background: swatch }} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
          {isPreviewing && onApplyPalette ? (
            <button
              type="button"
              class="gd-wb-theme-pill is-active"
              onClick={onApplyPalette}
              title={isEn ? "Save this theme as your Pi Studio default" : "将当前预览主题保存为 Pi Studio 默认主题"}
            >
              <span>{isEn ? "Apply" : "应用此主题"}</span>
            </button>
          ) : null}
        </div>
      </div>

      <div class="gd-wb-body">
        {/* Left: Resizable Project & Session Sidebar */}
        <aside class="gd-wb-sidebar" aria-hidden="true">
          <div class="gd-wb-new-btn">{isEn ? "+ New Session" : "+ 新建会话"}</div>
          <div class="gd-wb-proj-head">{isEn ? "Projects · 2" : "项目 · 2"}</div>
          <div class="gd-wb-sess-item is-active">{isEn ? "Auth middleware refactor" : "鉴权中间件重构与审查"}</div>
          <div class="gd-wb-sess-item">{isEn ? "Quota telemetry audit" : "配额统计链路排查"}</div>
          <div class="gd-wb-sess-item">{isEn ? "tokpulse · UI polish" : "tokpulse · 菜单栏打磨"}</div>
          <div class="gd-wb-sidebar-foot">
            <span>{isEn ? "220–400px" : "支持拖拽调宽"}</span>
            <span>✦ {isEn ? THEME_LABELS_EN[activePalette] : PALETTES.find((t) => t.id === activePalette)?.label}</span>
          </div>
        </aside>

        {/* Center: Streaming Conversation + Multi-Skill Composer */}
        <div class="gd-wb-chat">
          <div class="gd-wb-user-msg">
            <div class="gd-wb-tag-row">
              <span class="gd-wb-tag">/plan</span>
              <span class="gd-wb-tag">/skill:code-review</span>
              <span class="gd-wb-tag">/skill:security</span>
            </div>
            <span>{isEn ? "Audit token rotation and prepare a minimal patch." : "审查令牌轮换逻辑并给出最小改动补丁。"}</span>
          </div>

          <div class="gd-wb-ai-msg">
            <p>
              {isEn
                ? <>Isolated the stale-session race in <code>src/auth/token.ts:42</code> and verified deterministic tests.</>
                : <>已定位 <code>src/auth/token.ts:42</code> 的并发竞态并补齐边界单测，改动已同步到右侧双栏审查视图。</>}
            </p>
            <div class="gd-wb-sub-strip">
              <span>{isEn ? "Subagents · 2 completed" : "子 Agent 协同 · 已完成 2"}</span>
              <span class="gd-wb-diff-pill">2 files · +42 -11</span>
            </div>
          </div>

          <div class="gd-wb-composer" aria-hidden="true">
            <div class="gd-wb-composer-bar" />
            <div class="gd-wb-composer-foot">
              <div class="gd-wb-composer-pills">
                <span>GPT-5.4 · {isEn ? "High" : "高"}</span>
                <span>{isEn ? "Ask Sensitive" : "敏感确认"}</span>
                <span>98% cache</span>
              </div>
              <span class="gd-wb-send">↑</span>
            </div>
          </div>
        </div>

        {/* Right: Interactive Workbench Tabs */}
        <div class="gd-wb-right">
          <div class="gd-wb-tabs" role="tablist" aria-label={isEn ? "Workbench preview tabs" : "工作台视图切换"}>
            {SHOWCASE_TABS.map((tabId, idx) => {
              const selected = rightTab === tabId;
              const label =
                tabId === "diff"
                  ? (isEn ? "Split Diff" : "双栏 Diff")
                  : tabId === "preview"
                    ? (isEn ? "File Preview" : "分栏预览")
                    : (isEn ? "Terminal" : "交互终端");
              return (
                <button
                  key={tabId}
                  id={`gd-wb-tab-${tabId}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`gd-wb-panel-${tabId}`}
                  tabIndex={selected ? 0 : -1}
                  class={`gd-wb-tab${selected ? " is-active" : ""}`}
                  onClick={() => setRightTab(tabId)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {rightTab === "diff" ? (
            <div class="gd-wb-pane" role="tabpanel" id="gd-wb-panel-diff" aria-labelledby="gd-wb-tab-diff">
              <div>@@ -39,6 +39,8 @@ src/auth/token.ts</div>
              <div class="gd-wb-diff-line is-del">- if (pending) await pending.catch(() =&gt; {});</div>
              <div class="gd-wb-diff-line is-add">+ if (pending) await syncOrBlock(pending);</div>
              <div class="gd-wb-diff-line is-add">+ verifyStrictPermission(session);</div>
              <div>  return dispatchTurn(payload);</div>
            </div>
          ) : rightTab === "preview" ? (
            <div class="gd-wb-pane" role="tabpanel" id="gd-wb-panel-preview" aria-labelledby="gd-wb-tab-preview">
              <div class="gd-wb-split-preview">
                <div class="gd-wb-tree">
                  <span>src/</span>
                  <span class="is-selected">  auth/token.ts</span>
                  <span>  server/rpc.ts</span>
                  <span>test/</span>
                  <span>  auth.test.ts</span>
                </div>
                <div>
                  <div>export async function syncOrBlock() {"{"}</div>
                  <div>  const ok = await retrySync();</div>
                  <div>  if (!ok) throw new GuardError();</div>
                  <div>{"}"}</div>
                </div>
              </div>
            </div>
          ) : (
            <div class="gd-wb-pane" role="tabpanel" id="gd-wb-panel-terminal" aria-labelledby="gd-wb-tab-terminal">
              <div>$ npm run typecheck &amp;&amp; npm test</div>
              <div class="gd-wb-term-ok">✓ tsc --noEmit passed (0 errors)</div>
              <div class="gd-wb-term-ok">✓ Test Files 116 passed (116)</div>
              <div class="gd-wb-term-ok">✓ Tests 545 passed (545)</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
