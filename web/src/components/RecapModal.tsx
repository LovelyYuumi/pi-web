import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { SessionRecapResponse } from "@shared/types";
import { generateSessionRecapApi } from "../lib/api";
import { currentLanguage, uiText } from "../lib/i18n";
import { RefreshIcon } from "./Icons";
import { Dialog } from "./ui/Dialog";

interface RecapModalProps {
  open: boolean;
  sessionKey: string;
  onClose: () => void;
  onFillNextStep: (text: string) => void;
}

export function RecapModal({ open, sessionKey, onClose, onFillNextStep }: RecapModalProps) {
  const [data, setData] = useState<SessionRecapResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const runRecap = useCallback(async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    const seq = ++seqRef.current;
    setLoading(true);
    setError("");
    try {
      const res = await generateSessionRecapApi(
        sessionKey,
        { language: currentLanguage() === "en" ? "en" : "zh-CN" },
        ac.signal
      );
      if (seq !== seqRef.current || ac.signal.aborted) return;
      setData(res);
    } catch (err) {
      if (seq !== seqRef.current || ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : uiText("生成进展速览失败"));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [sessionKey]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      seqRef.current++;
      setLoading(false);
      setError("");
      return;
    }
    setData(null);
    void runRecap();
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [open, runRecap]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="m"
      title={uiText("进展速览 (/recap)")}
      description={uiText("只读提炼当前会话进展，不会压缩或改动原始对话。")}
      footer={
        <div class="handoff-footer">
          <button
            type="button"
            class="btn-ghost"
            disabled={loading}
            onClick={() => void runRecap()}
          >
            <RefreshIcon size={13} class={loading ? "spin-icon" : ""} />
            <span>{uiText("重新生成")}</span>
          </button>
          <div class="handoff-footer-actions">
            <button type="button" class="btn-secondary" onClick={onClose}>
              {uiText("关闭")}
            </button>
            {data?.nextStep ? (
              <button
                type="button"
                class="btn-primary"
                disabled={loading}
                onClick={() => {
                  onFillNextStep(data.nextStep);
                  onClose();
                }}
              >
                {uiText("将下一步填入输入框")}
              </button>
            ) : null}
          </div>
        </div>
      }
    >
      <div class="recap-body">
        {loading && !data ? (
          <div class="recap-loading">
            <RefreshIcon size={16} class="spin-icon" />
            <span>{uiText("正在梳理当前会话进展…")}</span>
          </div>
        ) : error ? (
          <div class="handoff-error" role="alert">{error}</div>
        ) : data ? (
          <>
            <div class="recap-section">
              <div class="recap-label">{uiText("当前目标")}</div>
              <p class="recap-goal">{data.goal}</p>
            </div>

            {data.completed.length > 0 ? (
              <div class="recap-section">
                <div class="recap-label">{uiText("已完成")}</div>
                <ul class="recap-list">
                  {data.completed.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {data.openItems.length > 0 ? (
              <div class="recap-section">
                <div class="recap-label">{uiText("未完成与待确认")}</div>
                <ul class="recap-list is-open">
                  {data.openItems.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {data.nextStep ? (
              <div class="recap-next-card">
                <div class="recap-label">{uiText("建议下一步")}</div>
                <p class="recap-next-text">{data.nextStep}</p>
              </div>
            ) : null}

            <div class="recap-meta">
              <span>{uiText("基于 {0} 轮对话", data.turnCount)}</span>
              {data.usedFallback ? (
                <span>{uiText("本地快速提炼")}</span>
              ) : data.modelLabel ? (
                <span class="mono">{data.modelLabel}</span>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
