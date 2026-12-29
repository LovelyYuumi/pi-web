import { useEffect, useRef, useState } from "preact/hooks";
import { uiText } from "../lib/i18n";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, WarningIcon } from "./Icons";
import "../styles/plan.css";

export type TodoStepStatus = "pending" | "in_progress" | "done" | "blocked" | "skipped";

export interface TodoStepItem {
  title: string;
  status: TodoStepStatus;
}

export interface TodoStepsState {
  title: string;
  steps: TodoStepItem[];
  revision: number;
  source: "tool" | "plan";
  updatedAt: number;
}

const VALID_STATUSES = new Set<string>(["pending", "in_progress", "done", "blocked", "skipped"]);

export function parseTodoStatus(raw?: string): TodoStepsState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<TodoStepsState>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.steps)) return null;
    const steps: TodoStepItem[] = [];
    for (const item of parsed.steps) {
      if (!item || typeof item !== "object") continue;
      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (!title) continue;
      const rawStatus = typeof item.status === "string" ? item.status : "pending";
      const status = (VALID_STATUSES.has(rawStatus) ? rawStatus : "pending") as TodoStepStatus;
      steps.push({ title, status });
    }
    if (steps.length === 0) return null;
    return {
      title: typeof parsed.title === "string" ? parsed.title.trim() : "",
      steps,
      revision: typeof parsed.revision === "number" ? parsed.revision : 1,
      source: parsed.source === "plan" ? "plan" : "tool",
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0
    };
  } catch {
    return null;
  }
}

interface TodoStepsBannerProps {
  sessionKey: string;
  state: TodoStepsState;
  isStreaming?: boolean;
}

const RING_RADIUS = 6.2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function TodoStepsBanner({ sessionKey, state, isStreaming = false }: TodoStepsBannerProps) {
  const [expanded, setExpanded] = useState(false);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  const total = state.steps.length;
  const doneCount = state.steps.filter((s) => s.status === "done").length;
  const skippedCount = state.steps.filter((s) => s.status === "skipped").length;
  const blockedStep = state.steps.find((s) => s.status === "blocked");
  const activeSteps = state.steps.filter((s) => s.status === "in_progress");
  const completedCount = doneCount + skippedCount;
  const allFinished = total > 0 && completedCount === total;
  const progress = total > 0 ? completedCount / total : 0;
  const dashOffset = RING_CIRCUMFERENCE * (1 - progress);

  const revisionKey = `${sessionKey}:${state.revision}:${state.updatedAt}`;
  const prevFinishedRef = useRef(allFinished);

  // Auto-collapse cleanly to the compact completed bar once every step finishes,
  // and reset collapse/dismiss state when switching sessions.
  useEffect(() => {
    setExpanded(false);
    setDismissedKey(null);
    prevFinishedRef.current = allFinished;
  }, [sessionKey]);

  useEffect(() => {
    if (!prevFinishedRef.current && allFinished) {
      setExpanded(false);
    }
    prevFinishedRef.current = allFinished;
  }, [allFinished]);

  if (dismissedKey === revisionKey) return null;

  const activeHeadline = allFinished
    ? state.title
      ? uiText("{0} · 全部步骤已完成", state.title)
      : uiText("全部步骤已完成")
    : activeSteps.length > 0
      ? activeSteps.length === 1
        ? activeSteps[0]!.title
        : uiText("{0} 等 {1} 项进行中", activeSteps[0]!.title, activeSteps.length)
      : blockedStep
        ? uiText("阻塞：{0}", blockedStep.title)
        : state.title || state.steps.find((s) => s.status === "pending")?.title || uiText("任务步骤清单");

  const statusTone = allFinished ? "is-done" : blockedStep ? "is-blocked" : activeSteps.length > 0 ? "is-active" : "";

  return (
    <section
      class={`todo-steps-banner ${statusTone}${expanded ? " is-expanded" : ""}`}
      aria-label={uiText("实时任务步骤清单")}
    >
      <div class="todo-steps-bar">
        <button
          type="button"
          class="todo-steps-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span class="todo-steps-ring" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r={RING_RADIUS} class="todo-steps-ring-track" stroke-width="1.8" />
              <circle
                cx="8"
                cy="8"
                r={RING_RADIUS}
                class="todo-steps-ring-fill"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-dasharray={RING_CIRCUMFERENCE}
                stroke-dashoffset={dashOffset}
                transform="rotate(-90 8 8)"
              />
            </svg>
          </span>

          <span class="todo-steps-badge">
            {allFinished ? uiText("已完成") : uiText("任务步骤")}
            <span class="todo-steps-count mono">
              {doneCount}/{total}
            </span>
          </span>

          {!allFinished && (activeSteps.length > 0 || isStreaming) ? (
            <span class="todo-steps-pulse" aria-hidden="true" />
          ) : null}

          <span class="todo-steps-headline" title={activeHeadline}>
            {activeHeadline}
          </span>

          <span class="todo-steps-chev" aria-hidden="true">
            {expanded ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
          </span>
        </button>

        {allFinished ? (
          <button
            type="button"
            class="todo-steps-dismiss"
            aria-label={uiText("关闭已完成清单")}
            data-tooltip={uiText("关闭清单")}
            onClick={() => setDismissedKey(revisionKey)}
          >
            <CloseIcon size={12} />
          </button>
        ) : null}
      </div>

      {expanded ? (
        <div class="todo-steps-body">
          {state.title && !allFinished ? <div class="todo-steps-title">{state.title}</div> : null}
          <ol class="todo-steps-list">
            {state.steps.map((step, idx) => (
              <li key={`${idx}-${step.title}`} class={`todo-step-row is-${step.status}`}>
                <span class="todo-step-icon" aria-hidden="true">
                  {step.status === "done" ? (
                    <CheckIcon size={12} />
                  ) : step.status === "in_progress" ? (
                    <span class="todo-step-dot-active" />
                  ) : step.status === "blocked" ? (
                    <WarningIcon size={12} />
                  ) : step.status === "skipped" ? (
                    <span class="todo-step-dash" />
                  ) : (
                    <span class="todo-step-dot-pending" />
                  )}
                </span>
                <span class="todo-step-text">{step.title}</span>
                {step.status === "in_progress" ? (
                  <span class="todo-step-tag">{uiText("进行中")}</span>
                ) : step.status === "blocked" ? (
                  <span class="todo-step-tag is-blocked">{uiText("阻塞")}</span>
                ) : step.status === "skipped" ? (
                  <span class="todo-step-tag is-skipped">{uiText("已跳过")}</span>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
