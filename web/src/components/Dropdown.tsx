import { apiFetch } from "../lib/api";
import { ExecutionDialog, strategyLabel } from "./ExecutionDialog";
import type { ExecutionView } from "@shared/execution";
import { thinkingLevelText, uiText } from "../lib/i18n";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { filterModelsByEnabledPatterns, modelKey } from "@shared/model-scope";
import { compareModelsByRank, type SafeModelInfo, type ThinkingLevel } from "@shared/types";
import {
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  SearchIcon,
  SlidersIcon
} from "./Icons";
import { FloatingPopover } from "./FloatingPopover";
import { NebulaThinkingSlider } from "./prism/NebulaThinkingSlider";

interface PopoverFrameProps {
  open: boolean;
  onClose: () => void;
  align?: "start" | "end";
  direction?: "down" | "up";
  widthClass?: string;
  trigger: ComponentChildren;
  children: ComponentChildren;
}

export function PopoverFrame({
  open,
  onClose,
  align = "start",
  direction = "up",
  widthClass = "",
  trigger,
  children
}: PopoverFrameProps) {
  const wrapRef = useRef<HTMLDivElement>(null);

  return (
    <div ref={wrapRef} class="picker-wrap">
      {trigger}
      <FloatingPopover
        open={open}
        anchorRef={wrapRef}
        onClose={onClose}
        preferredSide={direction}
        align={align}
        className={`picker-popover ${widthClass}`}
        role="group"
        ariaLabel={uiText("模型、思考强度与上下文窗口设置")}
      >
        {children}
      </FloatingPopover>
    </div>
  );
}

export function formatContextWindow(tokens: number): string {
  if (!tokens) return "";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  return `${Math.round(tokens / 1000)}K`;
}

const CONTEXT_PRESETS: Array<{ label: string; value: number | null }> = [
  { label: "默认", value: null },
  { label: "64K", value: 64_000 },
  { label: "128K", value: 128_000 },
  { label: "200K", value: 200_000 },
  { label: "256K", value: 256_000 },
  { label: "512K", value: 512_000 },
  { label: "1M", value: 1_000_000 }
];

export function ModelControlPicker({
  sessionKey, execution, codexFast,
  model,
  availableModels,
  enabledModels,
  thinkingLevel,
  availableThinkingLevels,
  isStreaming = false,
  disabled,
  updatingContextWindow = false,
  prismMode = false,
  direction = "up",
  onSelectModel,
  onSelectThinking,
  onChangeContextWindow,
  onOpenModelSettings
}: {
  sessionKey: string;
  execution?: ExecutionView;
  codexFast?: boolean | null;
  model?: SafeModelInfo;
  availableModels: SafeModelInfo[];
  enabledModels?: string[];
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: ThinkingLevel[];
  isStreaming?: boolean;
  disabled: boolean;
  updatingContextWindow?: boolean;
  prismMode?: boolean;
  direction?: "up" | "down";
  onSelectModel: (provider: string, modelId: string) => void;
  onSelectThinking: (level: ThinkingLevel) => void;
  onChangeContextWindow: (provider: string, modelId: string, contextWindow: number | null) => void;
  onOpenModelSettings?: () => void;
}) {
  const [fastPending, setFastPending] = useState(false);
  const [fastError, setFastError] = useState("");
  const canUseFast = model?.provider === "openai-codex" && typeof codexFast === "boolean";
  const fastOn = canUseFast && codexFast;
  useEffect(() => setFastError(""), [sessionKey, model?.provider, model?.id]);

  async function toggleFast() {
    if (!canUseFast || !model || fastPending) return;
    setFastPending(true);
    setFastError("");
    try {
      await apiFetch("/api/sessions/" + encodeURIComponent(sessionKey) + "/codex-fast", {
        method: "POST", body: JSON.stringify({ modelId: model.id, enabled: !codexFast })
      });
    } catch (error) {
      setFastError(error instanceof Error ? error.message : uiText("保存失败"));
    } finally {
      setFastPending(false);
    }
  }

  const [editStrategy, setEditStrategy] = useState(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [ctxExpanded, setCtxExpanded] = useState(false);
  const [customCtxK, setCustomCtxK] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setShowAll(false);
      setCtxExpanded(false);
      requestAnimationFrame(() => {
        searchRef.current?.focus({ preventScroll: true });
        const list = listRef.current;
        const selected = list?.querySelector<HTMLElement>(".picker-option.is-selected");
        if (list && selected) {
          const bounds = list.getBoundingClientRect();
          const option = selected.getBoundingClientRect();
          list.scrollTop += Math.max(0, option.bottom - bounds.bottom);
        }
      });
    }
  }, [open]);

  useEffect(() => {
    setCustomCtxK("");
  }, [model?.provider, model?.id]);

  const scopedModels = useMemo(
    () => filterModelsByEnabledPatterns(availableModels, enabledModels),
    [availableModels, enabledModels]
  );

  const hasActiveScope = Boolean(
    enabledModels &&
      enabledModels.length > 0 &&
      scopedModels.length > 0 &&
      scopedModels.length < availableModels.length
  );

  const scopedKeySet = useMemo(
    () => new Set(scopedModels.map((m) => modelKey(m).toLowerCase())),
    [scopedModels]
  );

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sourcePool =
      q || showAll || !hasActiveScope ? availableModels : scopedModels;

    const filtered = sourcePool.filter((m) => {
      if (!q) return true;
      return (
        (m.supportsCodexFast && (q === "fast" || q === "codex fast")) ||
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q) ||
        Boolean(m.label && m.label.toLowerCase().includes(q))
      );
    });
    const map = new Map<string, SafeModelInfo[]>();
    for (const m of filtered) {
      const list = map.get(m.provider) || [];
      list.push(m);
      map.set(m.provider, list);
    }
    for (const list of map.values()) {
      list.sort(compareModelsByRank);
    }
    return Array.from(map.entries());
  }, [availableModels, scopedModels, hasActiveScope, showAll, query]);

  const modelLabel = model ? model.name : uiText("选择模型");
  const showThinking = availableThinkingLevels.length > 1;
  const ctxText = model?.contextWindow ? formatContextWindow(model.contextWindow) : "";

  const applyCustomCtx = () => {
    if (!model || updatingContextWindow) return;
    const raw = Number(customCtxK.trim());
    if (!Number.isFinite(raw) || raw < 4 || raw > 10_000) return;
    onChangeContextWindow(model.provider, model.id, Math.round(raw * 1000));
    setCustomCtxK("");
  };

  return (<>
    <PopoverFrame
      open={open}
      onClose={() => setOpen(false)}
      align="start"
      direction={direction}
      widthClass="picker-popover-unified"
      trigger={
        <button
          type="button"
          class={`composer-pill picker-trigger picker-trigger-unified ${open ? "is-open" : ""}`}
          disabled={disabled || (availableModels.length === 0 && !model)}
          aria-expanded={open}
          aria-label={uiText("模型、思考强度与上下文窗口设置") + (fastOn ? " · Codex Fast" : "")}
          onClick={() => setOpen((v) => !v)}
          data-tooltip={
            model
              ? `${model.provider}/${model.id}${fastOn ? " · Codex Fast" : ""}${showThinking ? uiText(" · 思考：{0}", thinkingLevelText(thinkingLevel)) : ""}${ctxText ? uiText(" · 窗口：{0}", ctxText) : ""}`
              : uiText("选择模型与参数")
          }
        >
          {execution?.pool.length ? <span class="exec-active">{execution.locked ? uiText("锁定") : strategyLabel(execution.mode)}</span> : null}
          {fastOn && <span class="codex-fast-indicator" aria-hidden="true"><BoltIcon size={15}/></span>}
          <span class="picker-trigger-label">{modelLabel}</span>
          {showThinking ? (
            <span class="picker-trigger-thinking">{thinkingLevelText(thinkingLevel)}</span>
          ) : null}
          <ChevronDownIcon class="picker-chevron" />
        </button>
      }
    >
      {execution && <button type="button" class="exec-launch" disabled={isStreaming} onClick={() => {
        setOpen(false);
        setEditStrategy(true);
      }}>
        <SlidersIcon /><span>{uiText("执行策略")}</span>
        <small>{execution.pool.length ? strategyLabel(execution.mode) : uiText("手动选模")}</small>
        <ChevronDownIcon />
      </button>}
      <div class="picker-search-row">
        <SearchIcon class="picker-search-icon" />
        <input
          ref={searchRef}
          type="text"
          class="picker-search-input clean-input"
          placeholder={hasActiveScope ? uiText("搜索全部 {0} 个模型或供应商…", availableModels.length) : uiText("搜索模型或供应商…")}
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
        />
      </div>

      {isStreaming ? (
        <div class="picker-streaming-hint" role="status">
          {uiText("生成中切换模型或思考强度，将在下一步或下一轮生效")}
        </div>
      ) : null}

      <div ref={listRef} class="picker-list picker-list-unified" role="listbox" aria-label={uiText("选择模型")}>
        {grouped.length === 0 ? (
          <div class="picker-empty">{uiText("没有匹配的模型")}</div>
        ) : (
          grouped.map(([provider, list]) => (
            <div key={provider} class="picker-group">
              <div class="picker-group-label">{provider}</div>
              {list.map((m) => {
                const isSelected = model?.provider === m.provider && model?.id === m.id;
                const isScoped = hasActiveScope && scopedKeySet.has(modelKey(m).toLowerCase());
                return (
                  <button
                    key={`${m.provider}::${m.id}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={fastPending || (!!fastOn && isStreaming) || (!!execution?.pool.length && (isStreaming || !execution.pool.includes(modelKey(m))))}
                    class={`picker-option ${isSelected ? "is-selected" : ""}`}
                    onClick={() => {
                      onSelectModel(m.provider, m.id);
                      setOpen(false);
                    }}
                  >
                    <div class="picker-option-main">
                      <span class="picker-option-title">{m.name}</span>
                      <span class="picker-option-meta">
                        {isScoped && (showAll || query.trim()) ? <span class="mini-tag is-accent">{uiText("常用")}</span> : null}
                        {m.supportsCodexFast && <span class="mini-tag codex-fast-tag"><BoltIcon size={11}/>Fast</span>}
                        {m.label ? <span class="mini-tag">{m.label}</span> : null}
                        {execution?.pool.includes(modelKey(m)) ? <span class="mini-tag is-accent">{uiText("已授权")}</span> : null}
                        {m.reasoning ? <span class="mini-tag">{uiText("思考")}</span> : null}
                        {m.input.includes("image") ? <span class="mini-tag">{uiText("图像")}</span> : null}
                        {m.contextWindow ? <span>{formatContextWindow(m.contextWindow)}</span> : null}
                      </span>
                    </div>
                    <span class="picker-check">{isSelected ? <CheckIcon /> : null}</span>
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>

      {model ? (
        <div class="picker-config-tray">
          {canUseFast && <>
            <button type="button" class="codex-fast" role="switch" aria-checked={!!fastOn}
              aria-label="Codex Fast" aria-describedby="codex-fast-hint"
              disabled={disabled || isStreaming || fastPending} aria-busy={fastPending}
              onClick={() => void toggleFast()}>
              <span class="codex-fast-mark"><BoltIcon size={17}/></span>
              <span class="codex-fast-copy">
                <strong>Codex Fast</strong>
                <span id="codex-fast-hint">{isStreaming ? uiText("任务结束后可切换") :
                  execution?.pool.length ? uiText("锁定并加速当前模型，消耗更多订阅额度") :
                  uiText("加速当前模型，消耗更多订阅额度")}</span>
              </span>
              <span aria-hidden="true" class="codex-fast-track"/>
            </button>
            {fastError && <div role="alert" class="codex-fast-error">{fastError}</div>}
          </>}
          {showThinking ? (
            prismMode ? (
              <NebulaThinkingSlider
                levels={availableThinkingLevels}
                value={thinkingLevel}
                disabled={disabled}
                onChange={onSelectThinking}
              />
            ) : (
              <div class="picker-config-section picker-thinking-section">
                <span class="picker-config-label">{uiText("思考强度")}</span>
                <div class="picker-seg-row is-thinking" role="group" aria-label={uiText("思考强度")}>
                  {availableThinkingLevels.map((lvl) => {
                    const isActive = lvl === thinkingLevel;
                    return (
                      <button
                        key={lvl}
                        type="button"
                        class={`picker-seg-btn ${isActive ? "is-active" : ""}`}
                        aria-pressed={isActive}
                        onClick={() => onSelectThinking(lvl)}
                      >
                        {thinkingLevelText(lvl)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )
          ) : null}

          <div class="picker-config-section">
            <button
              type="button"
              class="picker-expand-row"
              aria-expanded={ctxExpanded}
              onClick={() => setCtxExpanded((v) => !v)}
              data-tooltip={uiText("调整当前模型的上下文窗口大小")}
            >
              <span class="picker-config-label">{uiText("上下文窗口")}</span>
              <span class="picker-expand-right">
                <span class="picker-config-val mono">
                  {updatingContextWindow ? uiText("应用中…") : ctxText || uiText("默认")}
                </span>
                <ChevronDownIcon size={13} class={`picker-sub-chevron ${ctxExpanded ? "is-open" : ""}`} />
              </span>
            </button>
            {ctxExpanded ? (
              <div class="picker-expand-body">
                <div class="picker-seg-row" role="group" aria-label={uiText("预设上下文窗口大小")}>
                  {CONTEXT_PRESETS.map((preset) => {
                    const isActive = preset.value !== null && model.contextWindow === preset.value;
                    return (
                      <button
                        key={uiText(preset.label)}
                        type="button"
                        class={`picker-seg-btn mono ${isActive ? "is-active" : ""}`}
                        disabled={updatingContextWindow}
                        aria-pressed={isActive}
                        onClick={() => onChangeContextWindow(model.provider, model.id, preset.value)}
                        data-tooltip={
                          preset.value === null
                            ? uiText("清除 modelOverrides，恢复 Pi 默认窗口")
                            : uiText("设置 {0} 上下文窗口为 {1}", model.id, preset.label)
                        }
                      >
                        {uiText(preset.label)}
                      </button>
                    );
                  })}
                </div>
                <div class="picker-custom-ctx-row">
                  <input
                    type="number"
                    min="4"
                    max="10000"
                    step="1"
                    class="clean-input picker-custom-ctx-input"
                    placeholder={uiText("自定义 K（如 300 表示 300K）")}
                    aria-label={uiText("自定义上下文窗口大小（单位 K）")}
                    disabled={updatingContextWindow}
                    value={customCtxK}
                    onInput={(e) => setCustomCtxK((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        applyCustomCtx();
                      }
                    }}
                  />
                  <button
                    type="button"
                    class="picker-apply-btn"
                    disabled={
                      updatingContextWindow ||
                      !customCtxK.trim() ||
                      !Number.isFinite(Number(customCtxK.trim())) ||
                      Number(customCtxK.trim()) < 4 ||
                      Number(customCtxK.trim()) > 10000
                    }
                    onClick={applyCustomCtx}
                  >{uiText("应用")}</button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {(hasActiveScope || onOpenModelSettings) ? (
        <div class="picker-footer-bar">
          {hasActiveScope && !query.trim() ? (
            <button
              type="button"
              class="picker-footer-btn"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll
                ? uiText("仅看已启用 ({0})", scopedModels.length)
                : uiText("显示全部 ({0})", availableModels.length)}
            </button>
          ) : (
            <span class="picker-footer-count">
              {hasActiveScope
                ? uiText("已启用 {0}/{1}", scopedModels.length, availableModels.length)
                : uiText("共 {0} 个模型", availableModels.length)}
            </span>
          )}
          {onOpenModelSettings ? (
            <button
              type="button"
              class="picker-footer-btn is-primary-link"
              onClick={() => {
                setOpen(false);
                onOpenModelSettings();
              }}
            >
              <SlidersIcon size={12} />
              <span>{uiText("管理模型与 Provider…")}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </PopoverFrame>
    {editStrategy && execution && <ExecutionDialog sessionKey={sessionKey} initial={execution} models={scopedModels} onClose={() => setEditStrategy(false)} />}
  </>);
}
