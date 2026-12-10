import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { generateSessionHandoff } from "../lib/api";
import { currentLanguage, uiText } from "../lib/i18n";
import { Dialog } from "./ui/Dialog";
import { RefreshIcon } from "./Icons";

interface HandoffModalProps {
  open: boolean;
  sessionKey: string;
  initialGoal: string;
  autoGenerate: boolean;
  onClose: () => void;
  onCommit: (params: { prompt: string; title: string; autoSend: boolean }) => Promise<void>;
}

export function HandoffModal({
  open,
  sessionKey,
  initialGoal,
  autoGenerate,
  onClose,
  onCommit
}: HandoffModalProps) {
  const [goal, setGoal] = useState(initialGoal);
  const [prompt, setPrompt] = useState("");
  const [title, setTitle] = useState("");
  const [modelLabel, setModelLabel] = useState<string | undefined>(undefined);
  const [usedFallback, setUsedFallback] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [committing, setCommitting] = useState<"draft" | "send" | null>(null);
  const [error, setError] = useState("");
  const seqRef = useRef(0);

  const runGenerate = useCallback(
    async (targetGoal: string) => {
      const seq = ++seqRef.current;
      setGenerating(true);
      setError("");
      try {
        const res = await generateSessionHandoff(sessionKey, {
          goal: targetGoal.trim(),
          language: currentLanguage() === "en" ? "en" : "zh-CN"
        });
        if (seq !== seqRef.current) return;
        setPrompt(res.prompt);
        setTitle(res.suggestedTitle || "");
        setModelLabel(res.modelLabel);
        setUsedFallback(Boolean(res.usedFallback));
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : uiText("生成交接简报失败"));
      } finally {
        if (seq === seqRef.current) setGenerating(false);
      }
    },
    [sessionKey]
  );

  useEffect(() => {
    if (!open) {
      seqRef.current++;
      setGenerating(false);
      setCommitting(null);
      setError("");
      return;
    }
    setGoal(initialGoal);
    setPrompt("");
    setTitle("");
    setModelLabel(undefined);
    setUsedFallback(false);
    setError("");
    if (autoGenerate) {
      void runGenerate(initialGoal);
    }
  }, [open, initialGoal, autoGenerate, runGenerate]);

  const handleCommit = async (autoSend: boolean) => {
    const trimmed = prompt.trim();
    if (!trimmed || committing || generating) return;
    setCommitting(autoSend ? "send" : "draft");
    setError("");
    try {
      await onCommit({ prompt: trimmed, title: title.trim(), autoSend });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("创建交接会话失败"));
    } finally {
      setCommitting(null);
    }
  };

  const canCommit = Boolean(prompt.trim()) && !generating && !committing;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="l"
      title={uiText("交接到新会话 (/handoff)")}
      description={uiText("将当前会话的关键结论、涉及文件与下一步目标提炼为自包含简报，在全新上下文窗口中无缝续跑。")}
      className="handoff-modal"
      footer={
        <div class="handoff-footer">
          <button type="button" class="btn-ghost" disabled={Boolean(committing)} onClick={onClose}>
            {uiText("取消")}
          </button>
          <div class="handoff-footer-actions">
            <button
              type="button"
              class="btn-secondary"
              disabled={!canCommit}
              onClick={() => void handleCommit(false)}
            >
              {committing === "draft" ? uiText("创建中…") : uiText("填入新会话输入框")}
            </button>
            <button
              type="button"
              class="btn-primary"
              disabled={!canCommit}
              onClick={() => void handleCommit(true)}
            >
              {committing === "send" ? uiText("发送中…") : uiText("新建并立即发送")}
            </button>
          </div>
        </div>
      }
    >
      <div class="handoff-body">
        <div class="handoff-field">
          <label class="handoff-label" for="handoff-goal-input">
            {uiText("新会话目标（可选）")}
          </label>
          <div class="handoff-goal-row">
            <input
              id="handoff-goal-input"
              type="text"
              class="ui-input"
              value={goal}
              disabled={generating || Boolean(committing)}
              placeholder={uiText("例如：继续实现前端交互并补齐单元测试（留空则自动承接当前未完成工作）")}
              onInput={(e) => setGoal(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.isComposing && !generating) {
                  e.preventDefault();
                  void runGenerate(goal);
                }
              }}
            />
            <button
              type="button"
              class="btn-secondary handoff-gen-btn"
              disabled={generating || Boolean(committing)}
              onClick={() => void runGenerate(goal)}
            >
              <RefreshIcon size={13} class={generating ? "spin-icon" : ""} />
              <span>
                {generating
                  ? uiText("提炼中…")
                  : prompt
                    ? uiText("重新生成")
                    : uiText("生成交接简报")}
              </span>
            </button>
          </div>
        </div>

        {error ? (
          <div class="handoff-notice is-error" role="alert">
            {error}
          </div>
        ) : null}

        {usedFallback && !generating ? (
          <div class="handoff-notice">
            {uiText("当前模型暂未返回摘要，已基于最近对话与涉及文件生成结构化草稿，你可直接编辑后发送。")}
          </div>
        ) : null}

        <div class="handoff-field">
          <div class="handoff-label-row">
            <label class="handoff-label" for="handoff-prompt-input">
              {uiText("交接简报（发送前可自由修改）")}
            </label>
            {modelLabel && !usedFallback ? (
              <span class="handoff-model-tag mono">{modelLabel}</span>
            ) : null}
          </div>
          <textarea
            id="handoff-prompt-input"
            class="ui-input handoff-textarea mono"
            rows={12}
            value={prompt}
            disabled={generating || Boolean(committing)}
            placeholder={
              generating
                ? uiText("正在提炼当前会话的决策、文件与待办…")
                : uiText("点击上方「生成交接简报」自动提炼，或直接输入你要带入新会话的上下文…")
            }
            onInput={(e) => setPrompt(e.currentTarget.value)}
          />
        </div>

        {prompt ? (
          <div class="handoff-field">
            <label class="handoff-label" for="handoff-title-input">
              {uiText("新会话标题（可选）")}
            </label>
            <input
              id="handoff-title-input"
              type="text"
              class="ui-input"
              value={title}
              disabled={generating || Boolean(committing)}
              placeholder={uiText("留空则按首条消息自动命名")}
              onInput={(e) => setTitle(e.currentTarget.value)}
            />
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
