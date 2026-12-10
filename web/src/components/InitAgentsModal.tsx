import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ProjectAgentsInitResponse } from "@shared/types";
import { generateInitAgentsApi, writeInitAgentsApi } from "../lib/api";
import { currentLanguage, uiText } from "../lib/i18n";
import { SafeMarkdown } from "../lib/markdown";
import { RefreshIcon } from "./Icons";
import { Dialog } from "./ui/Dialog";

interface InitAgentsModalProps {
  open: boolean;
  sessionKey: string;
  initialGuidance: string;
  onClose: () => void;
  onSaved: (targetPath: string) => void;
}

type InitViewMode = "preview" | "edit" | "existing";

export function InitAgentsModal({
  open,
  sessionKey,
  initialGuidance,
  onClose,
  onSaved
}: InitAgentsModalProps) {
  const [guidance, setGuidance] = useState(initialGuidance);
  const [meta, setMeta] = useState<ProjectAgentsInitResponse | null>(null);
  const [draft, setDraft] = useState("");
  const [viewMode, setViewMode] = useState<InitViewMode>("preview");
  const [generating, setGenerating] = useState(false);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState("");
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const runGenerate = useCallback(
    async (nextGuidance: string) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      const seq = ++seqRef.current;
      setGenerating(true);
      setError("");
      try {
        const res = await generateInitAgentsApi(
          sessionKey,
          {
            guidance: nextGuidance.trim(),
            language: currentLanguage() === "en" ? "en" : "zh-CN"
          },
          ac.signal
        );
        if (seq !== seqRef.current || ac.signal.aborted) return;
        setMeta(res);
        setDraft(res.draft);
        setViewMode("preview");
      } catch (err) {
        if (seq !== seqRef.current || ac.signal.aborted) return;
        setError(err instanceof Error ? err.message : uiText("生成 AGENTS.md 草稿失败"));
      } finally {
        if (seq === seqRef.current) setGenerating(false);
      }
    },
    [sessionKey]
  );

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      seqRef.current++;
      setGenerating(false);
      setWriting(false);
      setError("");
      return;
    }
    setGuidance(initialGuidance);
    setMeta(null);
    setDraft("");
    setViewMode("preview");
    setError("");
    void runGenerate(initialGuidance);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [open, initialGuidance, runGenerate]);

  const handleWrite = async () => {
    if (!draft.trim() || writing || generating) return;
    setWriting(true);
    setError("");
    try {
      const res = await writeInitAgentsApi(sessionKey, draft);
      onSaved(res.targetPath);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("写入 AGENTS.md 失败"));
    } finally {
      setWriting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="l"
      title={uiText("初始化项目指南 (/init)")}
      description={uiText("扫描当前项目结构与脚本命令，生成一份精炼的 AGENTS.md；确认后再写入磁盘。")}
      footer={
        <div class="handoff-footer">
          <button type="button" class="btn-ghost" disabled={writing} onClick={onClose}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class="btn-primary"
            disabled={generating || writing || !draft.trim()}
            onClick={() => void handleWrite()}
          >
            {writing
              ? uiText("写入中…")
              : meta?.exists
                ? uiText("更新 AGENTS.md")
                : uiText("写入 AGENTS.md")}
          </button>
        </div>
      }
    >
      <div class="init-agents-body">
        <div class="handoff-goal-row">
          <input
            type="text"
            class="ui-input"
            value={guidance}
            disabled={generating || writing}
            placeholder={uiText("补充要求（可选），例如：强调测试流程、目录约定或安全红线")}
            onInput={(e) => setGuidance(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.isComposing && !generating) {
                e.preventDefault();
                void runGenerate(guidance);
              }
            }}
          />
          <button
            type="button"
            class="btn-secondary handoff-gen-btn"
            disabled={generating || writing}
            onClick={() => void runGenerate(guidance)}
          >
            <RefreshIcon size={13} class={generating ? "spin-icon" : ""} />
            <span>{generating ? uiText("生成中…") : uiText("重新生成")}</span>
          </button>
        </div>

        {meta ? (
          <div class="init-agents-meta">
            <div class="init-agents-tags">
              <span class={`init-status-pill${meta.exists ? " is-update" : ""}`}>
                {meta.exists ? uiText("将更新已有 AGENTS.md") : uiText("将新建 AGENTS.md")}
              </span>
              {meta.detectedFiles.slice(0, 6).map((f) => (
                <span key={f} class="init-file-chip mono">{f}</span>
              ))}
            </div>
            <div class="init-view-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "preview"}
                class={`init-view-tab${viewMode === "preview" ? " is-active" : ""}`}
                onClick={() => setViewMode("preview")}
              >
                {uiText("预览")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "edit"}
                class={`init-view-tab${viewMode === "edit" ? " is-active" : ""}`}
                onClick={() => setViewMode("edit")}
              >
                {uiText("编辑")}
              </button>
              {meta.exists ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === "existing"}
                  class={`init-view-tab${viewMode === "existing" ? " is-active" : ""}`}
                  onClick={() => setViewMode("existing")}
                >
                  {uiText("原文件")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {error ? <div class="handoff-error" role="alert">{error}</div> : null}

        {generating && !draft ? (
          <div class="recap-loading">
            <RefreshIcon size={16} class="spin-icon" />
            <span>{uiText("正在扫描项目并起草 AGENTS.md…")}</span>
          </div>
        ) : viewMode === "edit" ? (
          <textarea
            class="ui-input init-agents-editor mono"
            rows={14}
            value={draft}
            disabled={writing}
            onInput={(e) => setDraft(e.currentTarget.value)}
          />
        ) : viewMode === "existing" ? (
          <div class="init-agents-preview">
            <SafeMarkdown text={meta?.existingContent || ""} />
          </div>
        ) : (
          <div class="init-agents-preview">
            <SafeMarkdown text={draft} />
          </div>
        )}

        {meta ? (
          <div class="recap-meta">
            <span class="mono">{meta.targetPath}</span>
            {meta.usedFallback ? (
              <span>{uiText("模板初稿（可直接编辑）")}</span>
            ) : meta.modelLabel ? (
              <span class="mono">{meta.modelLabel}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
