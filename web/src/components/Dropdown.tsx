import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { RegisteredProject, SafeModelInfo, ThinkingLevel } from "@shared/types";
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  GaugeIcon,
  SearchIcon,
  SparklesIcon
} from "./Icons";

interface PopoverFrameProps {
  open: boolean;
  onClose: () => void;
  align?: "start" | "end";
  widthClass?: string;
  trigger: ComponentChildren;
  children: ComponentChildren;
}

export function PopoverFrame({
  open,
  onClose,
  align = "end",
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
        <div class={`picker-popover align-${align} ${widthClass}`} role="listbox">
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
  disabled,
  onSelect
}: {
  model?: SafeModelInfo;
  availableModels: SafeModelInfo[];
  disabled: boolean;
  onSelect: (provider: string, modelId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [open]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = availableModels.filter((m) => {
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
  }, [availableModels, query]);

  const label = model ? model.name : "选择模型";

  return (
    <PopoverFrame
      open={open}
      onClose={() => setOpen(false)}
      align="end"
      widthClass="picker-popover-wide"
      trigger={
        <button
          type="button"
          class={`control-btn picker-trigger ${open ? "is-open" : ""}`}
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
          class="picker-search-input"
          placeholder="搜索模型或供应商…"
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
  onSelect
}: {
  level: ThinkingLevel;
  levels: ThinkingLevel[];
  disabled: boolean;
  onSelect: (level: ThinkingLevel) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <PopoverFrame
      open={open}
      onClose={() => setOpen(false)}
      align="end"
      widthClass="picker-popover-compact"
      trigger={
        <button
          type="button"
          class={`control-btn picker-trigger ${open ? "is-open" : ""}`}
          disabled={disabled}
          aria-expanded={open}
          aria-label="调整思考深度"
          onClick={() => setOpen((v) => !v)}
          title="思考深度"
        >
          <GaugeIcon class="control-icon" />
          <span class="picker-trigger-label">思考 · {THINKING_SHORT[level] || level}</span>
          <ChevronDownIcon class="picker-chevron" />
        </button>
      }
    >
      <div class="picker-group-label" style={{ padding: "4px 8px 6px" }}>
        思考深度档位
      </div>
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
              <div class="picker-option-main" style={{ flexDirection: "row", alignItems: "center", gap: "8px" }}>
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

export function ProjectPicker({
  projects,
  currentProjectId,
  onSelect
}: {
  projects: RegisteredProject[];
  currentProjectId: string;
  onSelect: (projectId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = projects.find((p) => p.projectId === currentProjectId) || projects[0];

  return (
    <PopoverFrame
      open={open}
      onClose={() => setOpen(false)}
      align="start"
      widthClass="picker-popover-full"
      trigger={
        <button
          type="button"
          class={`project-picker-trigger ${open ? "is-open" : ""}`}
          aria-expanded={open}
          aria-label="切换工作区项目"
          onClick={() => setOpen((v) => !v)}
          title={current?.cwd}
        >
          <span class="project-picker-icon">
            <FolderIcon />
          </span>
          <span class="project-picker-text">
            <span class="project-picker-name">{current?.name || "选择项目"}</span>
            {current ? <span class="project-picker-path">{current.cwd}</span> : null}
          </span>
          <ChevronDownIcon class="picker-chevron" />
        </button>
      }
    >
      <div class="picker-group-label" style={{ padding: "4px 8px 6px" }}>
        已打开项目 ({projects.length})
      </div>
      <div class="picker-list">
        {projects.map((p) => {
          const isSelected = p.projectId === currentProjectId;
          return (
            <button
              key={p.projectId}
              type="button"
              role="option"
              aria-selected={isSelected}
              class={`picker-option ${isSelected ? "is-selected" : ""}`}
              onClick={() => {
                setOpen(false);
                onSelect(p.projectId);
              }}
            >
              <div class="picker-option-main">
                <span class="picker-option-title">{p.name}</span>
                <span class="picker-option-path">{p.cwd}</span>
              </div>
              <span class="picker-check">{isSelected ? <CheckIcon /> : null}</span>
            </button>
          );
        })}
      </div>
    </PopoverFrame>
  );
}
