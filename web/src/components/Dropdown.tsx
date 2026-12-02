import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { filterModelsByEnabledPatterns, modelKey } from "@shared/model-scope";
import type { SafeModelInfo, ThinkingLevel } from "@shared/types";
import {
  CheckIcon,
  ChevronDownIcon,
  GaugeIcon,
  SearchIcon,
  SlidersIcon,
  SparklesIcon
} from "./Icons";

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

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  return (
    <div ref={wrapRef} class="picker-wrap">
      {trigger}
      {open ? (
        <div class={`picker-popover align-${align} dir-${direction} ${widthClass}`} role="listbox">
          {children}
        </div>
      ) : null}
    </div>
  );
}

function formatContextWindow(tokens: number): string {
  if (!tokens) return "";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  return `${Math.round(tokens / 1000)}K`;
}

export function ModelPicker({
  model,
  availableModels,
  enabledModels,
  disabled,
  direction = "up",
  onSelect,
  onOpenModelSettings
}: {
  model?: SafeModelInfo;
  availableModels: SafeModelInfo[];
  enabledModels?: string[];
  disabled: boolean;
  direction?: "up" | "down";
  onSelect: (provider: string, modelId: string) => void;
  onOpenModelSettings?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setShowAll(false);
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [open]);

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
    // Search across all models when typing; otherwise show scoped models (unless user toggled showAll)
    const sourcePool =
      q || showAll || !hasActiveScope ? availableModels : scopedModels;

    const filtered = sourcePool.filter((m) => {
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q)
      );
    });
    const map = new Map<string, SafeModelInfo[]>();
    for (const m of filtered) {
      const list = map.get(m.provider) || [];
      list.push(m);
      map.set(m.provider, list);
    }
    return Array.from(map.entries());
  }, [availableModels, scopedModels, hasActiveScope, showAll, query]);

  const label = model ? model.name : "选择模型";

  return (
    <PopoverFrame
      open={open}
      onClose={() => setOpen(false)}
      align="start"
      direction={direction}
      widthClass="picker-popover-wide"
      trigger={
        <button
          type="button"
          class={`composer-pill picker-trigger ${open ? "is-open" : ""}`}
          disabled={disabled || (availableModels.length === 0 && !model)}
          aria-expanded={open}
          aria-label="切换模型"
          onClick={() => setOpen((v) => !v)}
          title={model ? `${model.provider}/${model.id}` : "切换模型"}
        >
          <SparklesIcon class="control-icon" />
          <span class="picker-trigger-label">{label}</span>
          <ChevronDownIcon class="picker-chevron" />
        </button>
      }
    >
      <div class="picker-search-row">
        <SearchIcon class="picker-search-icon" />
        <input
          ref={searchRef}
          type="text"
          class="picker-search-input clean-input"
          placeholder={hasActiveScope ? `搜索全部 ${availableModels.length} 个模型或供应商…` : "搜索模型或供应商…"}
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
        />
      </div>
      <div class="picker-list">
        {grouped.length === 0 ? (
          <div class="picker-empty">没有匹配的模型</div>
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
                    class={`picker-option ${isSelected ? "is-selected" : ""}`}
                    onClick={() => {
                      setOpen(false);
                      onSelect(m.provider, m.id);
                    }}
                  >
                    <div class="picker-option-main">
                      <span class="picker-option-title">{m.name}</span>
                      <span class="picker-option-meta">
                        {isScoped && (showAll || query.trim()) ? <span class="mini-tag is-accent">常用</span> : null}
                        {m.reasoning ? <span class="mini-tag">思考</span> : null}
                        {m.input.includes("image") ? <span class="mini-tag">图像</span> : null}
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
      {(hasActiveScope || onOpenModelSettings) ? (
        <div class="picker-footer-bar">
          {hasActiveScope && !query.trim() ? (
            <button
              type="button"
              class="picker-footer-btn"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll
                ? `仅看已启用 (${scopedModels.length})`
                : `显示全部 (${availableModels.length})`}
            </button>
          ) : (
            <span class="picker-footer-count">
              {hasActiveScope
                ? `已启用 ${scopedModels.length}/${availableModels.length}`
                : `共 ${availableModels.length} 个模型`}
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
              <span>管理模型与 Provider…</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </PopoverFrame>
  );
}

const THINKING_SHORT: Record<ThinkingLevel, string> = {
  off: "关",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大"
};

const THINKING_BARS: Record<ThinkingLevel, number> = {
  off: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 5
};

export function ThinkingPicker({
  level,
  levels,
  disabled,
  direction = "up",
  onSelect
}: {
  level: ThinkingLevel;
  levels: ThinkingLevel[];
  disabled: boolean;
  direction?: "up" | "down";
  onSelect: (level: ThinkingLevel) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <PopoverFrame
      open={open}
      onClose={() => setOpen(false)}
      align="start"
      direction={direction}
      widthClass="picker-popover-compact"
      trigger={
        <button
          type="button"
          class={`composer-pill picker-trigger ${open ? "is-open" : ""}`}
          disabled={disabled}
          aria-expanded={open}
          aria-label="调整思考强度"
          onClick={() => setOpen((v) => !v)}
          title="思考强度"
        >
          <GaugeIcon class="control-icon" />
          <span class="picker-trigger-label">思考 · {THINKING_SHORT[level] || level}</span>
          <ChevronDownIcon class="picker-chevron" />
        </button>
      }
    >
      <div class="picker-group-label picker-head-pad">思考深度档位</div>
      <div class="picker-list">
        {levels.map((lvl) => {
          const isSelected = lvl === level;
          const activeBars = THINKING_BARS[lvl] ?? 0;
          return (
            <button
              key={lvl}
              type="button"
              role="option"
              aria-selected={isSelected}
              class={`picker-option ${isSelected ? "is-selected" : ""}`}
              onClick={() => {
                setOpen(false);
                onSelect(lvl);
              }}
            >
              <div class="picker-option-row">
                <span class="thinking-bars" aria-hidden="true">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <span key={n} class={`thinking-bar ${n <= activeBars ? "on" : ""}`} />
                  ))}
                </span>
                <span class="picker-option-title">{THINKING_SHORT[lvl] || lvl}</span>
              </div>
              <span class="picker-check">{isSelected ? <CheckIcon /> : null}</span>
            </button>
          );
        })}
      </div>
    </PopoverFrame>
  );
}
