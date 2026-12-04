import { useEffect, useId, useRef, useState } from "preact/hooks";
import type {
  AskQuestionAnswer,
  AskQuestionItem,
  ExtensionDialogRequest,
  ExtensionDialogResponsePayload
} from "@shared/types";
import { uiText } from "../lib/i18n";
import { CheckIcon, CloseIcon, HelpCircleIcon } from "./Icons";

type AskQuestionDialogRequest = Extract<ExtensionDialogRequest, { method: "ask_question" }>;

interface AskQuestionDialogProps {
  dialog: AskQuestionDialogRequest;
  queueRemaining: number;
  onRespond: (dialogId: string, response: ExtensionDialogResponsePayload) => Promise<void>;
}

interface QuestionDraft {
  selected: string[];
  useOther: boolean;
  customText: string;
}

function emptyDrafts(questions: AskQuestionItem[]): Record<string, QuestionDraft> {
  const out: Record<string, QuestionDraft> = {};
  for (const q of questions) {
    out[q.id] = { selected: [], useOther: false, customText: "" };
  }
  return out;
}

function hasValidDraftAnswer(q: AskQuestionItem, draft: QuestionDraft | undefined): boolean {
  if (!draft) return false;
  const hasSelected = draft.selected.length > 0;
  const hasCustom = q.allowCustom !== false && draft.useOther && draft.customText.trim().length > 0;
  return hasSelected || hasCustom;
}

export function AskQuestionDialog({ dialog, queueRemaining, onRespond }: AskQuestionDialogProps) {
  const panelRef = useRef<HTMLDialogElement>(null);
  const stepLegendRef = useRef<HTMLLegendElement>(null);
  const firstOptionRef = useRef<HTMLInputElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const errorId = useId();
  const baseId = useId();

  const [stepIndex, setStepIndex] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>(() =>
    emptyDrafts(dialog.questions)
  );

  useEffect(() => {
    setDrafts(emptyDrafts(dialog.questions));
    setStepIndex(0);
    setMinimized(false);
    setBusy(false);
    setErrorMsg("");
  }, [dialog.id]);

  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    if (!minimized) {
      if (!el.open) {
        if (typeof el.show === "function") el.show();
        else el.setAttribute("open", "");
      }
    } else if (el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
    }
  }, [minimized, dialog.id]);

  const currentQuestion = dialog.questions[stepIndex] ?? dialog.questions[0];
  const currentDraft = currentQuestion ? drafts[currentQuestion.id] : undefined;
  const totalQuestions = dialog.questions.length;
  const isLastStep = stepIndex >= totalQuestions - 1;

  const submitPayload = async (payload: ExtensionDialogResponsePayload) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg("");
    try {
      await onRespond(dialog.id, payload);
    } finally {
      setBusy(false);
    }
  };

  const updateQuestionDraft = (qId: string, updater: (prev: QuestionDraft) => QuestionDraft) => {
    setErrorMsg("");
    setDrafts((prev) => ({
      ...prev,
      [qId]: updater(prev[qId] ?? { selected: [], useOther: false, customText: "" })
    }));
  };

  const handleSelectSingle = (q: AskQuestionItem, label: string) => {
    updateQuestionDraft(q.id, () => ({
      selected: [label],
      useOther: false,
      customText: ""
    }));
  };

  const handleSelectSingleOther = (q: AskQuestionItem) => {
    updateQuestionDraft(q.id, (prev) => ({
      selected: [],
      useOther: true,
      customText: prev.customText
    }));
    window.setTimeout(() => customInputRef.current?.focus(), 0);
  };

  const handleToggleMulti = (q: AskQuestionItem, label: string) => {
    updateQuestionDraft(q.id, (prev) => {
      const exists = prev.selected.includes(label);
      return {
        ...prev,
        selected: exists ? prev.selected.filter((x) => x !== label) : [...prev.selected, label]
      };
    });
  };

  const handleToggleMultiOther = (q: AskQuestionItem) => {
    updateQuestionDraft(q.id, (prev) => {
      const nextUseOther = !prev.useOther;
      if (nextUseOther) {
        window.setTimeout(() => customInputRef.current?.focus(), 0);
      }
      return {
        ...prev,
        useOther: nextUseOther,
        customText: nextUseOther ? prev.customText : ""
      };
    });
  };

  const handleCustomInput = (q: AskQuestionItem, value: string) => {
    updateQuestionDraft(q.id, (prev) => ({
      selected: q.multiSelect ? prev.selected : [],
      useOther: value.trim().length > 0 || prev.useOther,
      customText: value
    }));
  };

  const moveStep = (nextIdx: number) => {
    setErrorMsg("");
    setStepIndex(nextIdx);
    window.setTimeout(() => {
      stepLegendRef.current?.focus();
    }, 0);
  };

  const handleNextStep = () => {
    if (!currentQuestion) return;
    if (!hasValidDraftAnswer(currentQuestion, currentDraft)) {
      setErrorMsg(uiText("请先选择至少一个选项，或填写自定义说明。"));
      firstOptionRef.current?.focus();
      return;
    }
    moveStep(Math.min(totalQuestions - 1, stepIndex + 1));
  };

  const handleFormSubmit = (e: Event) => {
    e.preventDefault();
    if (busy) return;

    if (!isLastStep) {
      handleNextStep();
      return;
    }

    for (let i = 0; i < dialog.questions.length; i++) {
      const q = dialog.questions[i]!;
      const d = drafts[q.id];
      if (!hasValidDraftAnswer(q, d)) {
        setStepIndex(i);
        setErrorMsg(uiText("请先完成第 {0} 题的选择或填写自定义说明。", i + 1));
        window.setTimeout(() => firstOptionRef.current?.focus(), 0);
        return;
      }
    }

    const answers: AskQuestionAnswer[] = dialog.questions.map((q) => {
      const d = drafts[q.id]!;
      const custom = q.allowCustom !== false && d.useOther ? d.customText.trim() : "";
      return {
        id: q.id,
        question: q.question,
        selected: q.multiSelect ? d.selected : custom ? [] : d.selected,
        ...(custom ? { customText: custom } : {})
      };
    });

    void submitPayload({ value: JSON.stringify({ answers }) });
  };

  if (minimized) {
    return (
      <section class="ext-dialog-banner askq-minimized-banner" role="region" aria-label={dialog.title}>
        <div class="ext-dialog-head">
          <span class="askq-minimized-title">
            <HelpCircleIcon size={15} />
            <span>
              {dialog.title} · {uiText("共 {0} 题等待你的选择", totalQuestions)}
            </span>
          </span>
          <div class="ext-dialog-actions">
            <button type="button" class="btn-primary" disabled={busy} onClick={() => setMinimized(false)}>
              {uiText("继续作答")}
            </button>
            <button
              type="button"
              class="btn-ghost"
              disabled={busy}
              onClick={() => void submitPayload({ cancelled: true })}
            >
              {uiText("取消")}
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <dialog
      ref={panelRef}
      class="askq-dock"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.isComposing && !busy) {
          e.preventDefault();
          e.stopPropagation();
          void submitPayload({ cancelled: true });
        }
      }}
    >
      <div class="askq-header">
        <div class="askq-header-main">
          <span class="askq-badge">
            <HelpCircleIcon size={13} />
            <span>{uiText("需要你的决策")}</span>
          </span>
          <h2 id={titleId} class="askq-title">
            {dialog.title}
          </h2>
          {queueRemaining > 0 ? (
            <span class="askq-queue-note">
              {uiText("队列中还有 {0} 项", queueRemaining)}
            </span>
          ) : null}
        </div>
        <div class="askq-header-actions">
          <button
            type="button"
            class="btn-ghost-sm"
            disabled={busy}
            onClick={() => setMinimized(true)}
          >
            {uiText("收起")}
          </button>
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            disabled={busy}
            aria-label={uiText("取消")}
            data-tooltip={uiText("取消（Esc）")}
            onClick={() => void submitPayload({ cancelled: true })}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      {totalQuestions > 1 ? (
        <nav class="askq-progress" aria-label={uiText("问题进度")}>
          <ol class="askq-progress-list">
            {dialog.questions.map((q, idx) => {
              const answered = hasValidDraftAnswer(q, drafts[q.id]);
              const isCurrent = idx === stepIndex;
              return (
                <li key={q.id}>
                  <button
                    type="button"
                    class={`askq-step-pill ${isCurrent ? "is-current" : ""} ${answered ? "is-answered" : ""}`}
                    aria-current={isCurrent ? "step" : undefined}
                    onClick={() => moveStep(idx)}
                  >
                    <span class="askq-step-num">{answered && !isCurrent ? <CheckIcon size={11} /> : idx + 1}</span>
                    <span class="askq-step-label">{q.header || uiText("第 {0} 题", idx + 1)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      ) : null}

      <form class="askq-form" onSubmit={handleFormSubmit} noValidate>
        <div class="askq-body">
          {dialog.questions.map((q, qIdx) => {
            const isCurrent = qIdx === stepIndex;
            const draft = drafts[q.id] ?? { selected: [], useOther: false, customText: "" };
            const selectedCount = draft.selected.length + (q.allowCustom !== false && draft.useOther && draft.customText.trim() ? 1 : 0);

            return (
              <fieldset
                key={q.id}
                class="askq-fieldset"
                hidden={!isCurrent}
                aria-describedby={errorMsg && isCurrent ? errorId : undefined}
              >
                <legend
                  ref={isCurrent ? stepLegendRef : undefined}
                  tabIndex={-1}
                  class="askq-legend"
                >
                  <span class="askq-legend-row">
                    {q.header ? <span class="askq-chip">{q.header}</span> : null}
                    <span class="askq-mode-tag">
                      {q.multiSelect
                        ? selectedCount > 0
                          ? uiText("多选 · 已选 {0} 项", selectedCount)
                          : uiText("多选")
                        : uiText("单选")}
                    </span>
                  </span>
                  <span class="askq-question-text">{q.question}</span>
                </legend>

                <div class="askq-options">
                  {q.options.map((opt, optIdx) => {
                    const inputId = `${baseId}-${q.id}-opt-${optIdx}`;
                    const checked = draft.selected.includes(opt.label);
                    return (
                      <div key={opt.label} class={`askq-option ${checked ? "is-selected" : ""}`}>
                        <input
                          ref={isCurrent && optIdx === 0 ? firstOptionRef : undefined}
                          id={inputId}
                          class="askq-option-control"
                          type={q.multiSelect ? "checkbox" : "radio"}
                          name={`askq-${q.id}`}
                          value={opt.label}
                          checked={checked}
                          autofocus={isCurrent && optIdx === 0}
                          onChange={() =>
                            q.multiSelect ? handleToggleMulti(q, opt.label) : handleSelectSingle(q, opt.label)
                          }
                        />
                        <label htmlFor={inputId} class="askq-option-label">
                          <span class="askq-option-head">
                            <span class="askq-option-title">{opt.label}</span>
                            {opt.recommended ? (
                              <span class="askq-rec-badge">{uiText("推荐")}</span>
                            ) : null}
                          </span>
                          {opt.description ? (
                            <span class="askq-option-desc">{opt.description}</span>
                          ) : null}
                        </label>
                      </div>
                    );
                  })}

                  {q.allowCustom !== false ? (() => {
                    const otherId = `${baseId}-${q.id}-other`;
                    const customFieldId = `${baseId}-${q.id}-custom-text`;
                    return (
                      <div class={`askq-option is-other ${draft.useOther ? "is-selected" : ""}`}>
                        <input
                          ref={isCurrent && q.options.length === 0 ? firstOptionRef : undefined}
                          id={otherId}
                          class="askq-option-control"
                          type={q.multiSelect ? "checkbox" : "radio"}
                          name={`askq-${q.id}`}
                          value="__other__"
                          checked={draft.useOther}
                          onChange={() =>
                            q.multiSelect ? handleToggleMultiOther(q) : handleSelectSingleOther(q)
                          }
                        />
                        <div class="askq-other-body">
                          <label htmlFor={otherId} class="askq-option-label">
                            <span class="askq-option-head">
                              <span class="askq-option-title">{uiText("其他（自定义输入）")}</span>
                            </span>
                          </label>
                          {draft.useOther ? (
                            <div class="askq-custom-wrap">
                              <label htmlFor={customFieldId} class="visually-hidden">
                                {uiText("请输入你的具体想法")}
                              </label>
                              <input
                                ref={isCurrent ? customInputRef : undefined}
                                id={customFieldId}
                                class="askq-custom-input"
                                type="text"
                                value={draft.customText}
                                placeholder={uiText("请输入你的具体说明…")}
                                onInput={(e) =>
                                  handleCustomInput(q, (e.target as HTMLInputElement).value)
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.isComposing) {
                                    e.preventDefault();
                                    if (!isLastStep) handleNextStep();
                                    else handleFormSubmit(e);
                                  }
                                }}
                              />
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })() : null}
                </div>
              </fieldset>
            );
          })}
        </div>

        <div id={errorId} class="askq-error" aria-live="polite">
          {errorMsg}
        </div>

        <footer class="askq-footer">
          <div class="askq-footer-left">
            {totalQuestions > 1 && stepIndex > 0 ? (
              <button
                type="button"
                class="btn-secondary"
                disabled={busy}
                onClick={() => moveStep(stepIndex - 1)}
              >
                {uiText("上一题")}
              </button>
            ) : (
              <button
                type="button"
                class="btn-ghost"
                disabled={busy}
                onClick={() => void submitPayload({ cancelled: true })}
              >
                {uiText("取消并跳过")}
              </button>
            )}
          </div>
          <div class="askq-footer-right">
            {totalQuestions > 1 && !isLastStep ? (
              <button
                type="button"
                class="btn-primary"
                disabled={busy}
                onClick={handleNextStep}
              >
                {uiText("下一题 ({0}/{1})", stepIndex + 1, totalQuestions)}
              </button>
            ) : (
              <button type="submit" class="btn-primary" disabled={busy}>
                {busy ? uiText("提交中…") : uiText("提交选择")}
              </button>
            )}
          </div>
        </footer>
      </form>
    </dialog>
  );
}
