import { useState } from "preact/hooks";
import type { PlanModeState } from "@shared/types";
import { uiText } from "../lib/i18n";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PencilIcon,
  ShieldIcon,
  StopIcon,
  TargetIcon,
  WarningIcon
} from "./Icons";
import "../styles/plan.css";

export function parsePlanStatus(raw?: string): PlanModeState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PlanModeState>;
    if (!parsed || typeof parsed !== "object" || !parsed.active) return null;
    return {
      active: true,
      status:
        parsed.status === "awaiting_approval" ||
        parsed.status === "approved" ||
        parsed.status === "stopped"
          ? parsed.status
          : "planning",
      checkIndexes: Array.isArray(parsed.checkIndexes) ? parsed.checkIndexes.filter(Number.isSafeInteger) : [],
      topic: typeof parsed.topic === "string" ? parsed.topic : "",
      revision: typeof parsed.revision === "number" ? parsed.revision : 0,
      leafId: typeof parsed.leafId === "string" ? parsed.leafId : null,
      sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : null,
      plan:
        parsed.plan && typeof parsed.plan === "object"
          ? {
              title: typeof parsed.plan.title === "string" ? parsed.plan.title : "",
              summary: typeof parsed.plan.summary === "string" ? parsed.plan.summary : "",
              steps: Array.isArray(parsed.plan.steps) ? parsed.plan.steps : [],
              files: Array.isArray(parsed.plan.files) ? parsed.plan.files : [],
              requirements: Array.isArray(parsed.plan.requirements) ? parsed.plan.requirements.filter(
                r => typeof r?.text === "string" && Array.isArray(r.checks) && r.checks.every(Number.isSafeInteger)) : undefined,
              verification: Array.isArray(parsed.plan.verification) ? parsed.plan.verification : [],
              risks: Array.isArray(parsed.plan.risks) ? parsed.plan.risks : []
            }
          : null,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now()
    };
  } catch {
    return null;
  }
}

interface PlanBannerProps {
  state: PlanModeState;
  busy?: boolean;
  disabled?: boolean;
  providerSupported: boolean;
  onApprove: (state: PlanModeState) => Promise<void>;
  onApproveAsGoal: (state: PlanModeState) => Promise<void>;
  onApproveWithTaskBoard?: (state: PlanModeState) => Promise<void>;
  onRevise: (state: PlanModeState) => void;
  onStop: () => Promise<void>;
  onOpenFile: (path: string) => void;
}

export function PlanBanner({
  state,
  busy = false,
  disabled = false,
  providerSupported,
  onApprove,
  onApproveAsGoal,
  onApproveWithTaskBoard,
  onRevise,
  onStop,
  onOpenFile
}: PlanBannerProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [pendingAction, setPendingAction] = useState<"approve" | "goal" | "board" | "stop" | null>(null);

  const isAwaiting = state.status === "awaiting_approval" && Boolean(state.plan);
  const actionLocked = disabled || pendingAction !== null;
  const displayTitle = state.plan?.title || state.topic || uiText("正在只读调研代码与架构…");

  const runAction = async (kind: "approve" | "goal" | "board" | "stop", fn: () => Promise<void>) => {
    if (actionLocked) return;
    setPendingAction(kind);
    try {
      await fn();
    } catch {
      // The send handler reports failures. Leave the current revision available for retry.
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <section
      class={`plan-mode-banner${!providerSupported ? " is-unsupported" : ""}`}
      role="status"
      aria-label={uiText("只读规划模式")}
    >
      <div class="plan-mode-header">
        <div class="plan-mode-header-main">
          <span class="plan-mode-pill">
            <ShieldIcon size={13} />
            <span>{uiText(isAwaiting ? "方案待审批" : "规划模式 · 只读")}</span>
          </span>
          {state.revision > 0 ? <span class="plan-mode-rev">v{state.revision}</span> : null}
          <span class="plan-mode-title" data-tooltip={displayTitle}>{displayTitle}</span>
        </div>

        <div class="plan-mode-header-actions">
          {isAwaiting ? (
            <button
              type="button"
              class="btn-secondary plan-mode-toggle-btn"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((v) => !v)}
            >
              {collapsed ? <ChevronRightIcon size={13} /> : <ChevronDownIcon size={13} />}
              <span>{uiText(collapsed ? "展开方案" : "收起")}</span>
            </button>
          ) : null}
          <button
            type="button"
            class="btn-secondary plan-mode-stop-btn"
            disabled={actionLocked}
            onClick={() => void runAction("stop", onStop)}
          >
            <StopIcon size={11} />
            <span>{uiText(pendingAction === "stop" ? "退出中…" : "退出规划")}</span>
          </button>
        </div>
      </div>

      {!providerSupported ? (
        <div class="plan-mode-warning">
          <WarningIcon size={13} />
          <span>{uiText("当前模型供应商不支持 Pi 只读工具守卫，请退出 /plan 或切回原生 Pi 模型。")}</span>
        </div>
      ) : null}

      {isAwaiting && state.plan && !collapsed ? (
        <>
        <div class="plan-mode-card-body">
          {state.plan.summary ? <p class="plan-mode-summary">{state.plan.summary}</p> : null}

          {state.plan.steps.length > 0 ? (
            <div class="plan-mode-section">
              <span class="plan-mode-section-label">{uiText("实施步骤")}</span>
              <ol class="plan-mode-steps">
                {state.plan.steps.map((step, i) => (
                  <li key={i} class="plan-mode-step-item">
                    <span>{step.title}</span>
                    {step.detail ? <span class="plan-mode-step-detail">— {step.detail}</span> : null}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {state.plan.files.length > 0 ? (
            <div class="plan-mode-section">
              <span class="plan-mode-section-label">{uiText("涉及文件（点击在工作台查看）")}</span>
              <div class="plan-mode-files">
                {state.plan.files.map((file, i) => (
                  <button
                    key={`${file.path}:${i}`}
                    type="button"
                    class="plan-mode-file-chip"
                    data-tooltip={file.reason || file.path}
                    onClick={() => onOpenFile(file.path)}
                  >
                    <span class="plan-mode-file-action">{file.action}</span>
                    <span class="plan-mode-file-path">{file.path}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {!!state.plan.requirements?.length && (
            <div class="plan-mode-section">
              <span class="plan-mode-section-label">{uiText("需求与验收项")}</span>
              <ul class="plan-coverage">
                {state.plan.requirements.map((row,i) => <li key={i}>
                  <span>{row.text}</span>
                  <span>{row.checks.map(n => "#" + n).join(" · ")}</span>
                </li>)}
              </ul>
            </div>
          )}

          {state.plan.verification.length > 0 ? (
            <div class="plan-mode-section">
              <span class="plan-mode-section-label">{uiText("验证清单")}</span>
              <ul class="plan-mode-checks">
                {state.plan.verification.map((item, i) => {
                  const tracked = state.checkIndexes?.includes(i);
                  return <li key={i}>
                    <span class={tracked ? "plan-check-command" : ""}><span>{tracked ? uiText("命令") : uiText("手动核对")}</span> #{i+1}</span>
                    {tracked ? <code>{item}</code> : <span>{item}</span>}
                  </li>;
                })}
              </ul>
              <span class="plan-check-note">
                {uiText("转入目标模式后会核对命令结果。手动项在交付前一次确认。")}
              </span>
            </div>
          ) : null}

          {state.plan.risks.length > 0 ? (
            <div class="plan-mode-section">
              <span class="plan-mode-section-label">{uiText("风险与边界")}</span>
              <ul class="plan-mode-list">
                {state.plan.risks.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}

        </div>
        <div class="plan-mode-actions">
            <button
              type="button"
              class="btn-primary plan-mode-action-btn"
              disabled={actionLocked || busy || !providerSupported}
              onClick={() => void runAction("approve", () => onApprove(state))}
            >
              <CheckIcon size={13} />
              <span>{uiText(pendingAction === "approve" ? "批准中…" : "批准并执行")}</span>
            </button>
            <button
              type="button"
              class="btn-secondary plan-mode-action-btn"
              disabled={actionLocked || busy || !providerSupported}
              onClick={() => void runAction("goal", () => onApproveAsGoal(state))}
            >
              <TargetIcon size={13} />
              <span>{uiText(pendingAction === "goal" ? "启动中…" : "转入 /goal 执行")}</span>
            </button>
            {onApproveWithTaskBoard ? (
              <button
                type="button"
                class="btn-secondary plan-mode-action-btn"
                disabled={actionLocked || busy || !providerSupported}
                onClick={() => void runAction("board", () => onApproveWithTaskBoard(state))}
              >
                <TargetIcon size={13} />
                <span>{uiText(pendingAction === "board" ? "生成任务板中…" : "生成任务板并执行")}</span>
              </button>
            ) : null}
            <button
              type="button"
              class="btn-secondary plan-mode-action-btn"
              disabled={actionLocked}
              onClick={() => onRevise(state)}
            >
              <PencilIcon size={12} />
              <span>{uiText("提出修改意见")}</span>
            </button>
        </div>
        </>
      ) : null}
    </section>
  );
}
