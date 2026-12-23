import type { BrowserVerifySummary, Turn } from "@shared/types";
import { verifyArtifactUrl } from "../lib/api";
import { uiText } from "../lib/i18n";
import type { LightboxImageItem } from "../lib/image-lightbox";
import { AlertIcon, CheckIcon, GitBranchIcon } from "./Icons";

interface DeliveryArtifactCardProps {
  sessionKey: string;
  turns: readonly Turn[];
  verifications: readonly BrowserVerifySummary[];
  changedFileCount: number;
  onReviewDiff: () => void;
  onPreview: (items: LightboxImageItem[], start: number) => void;
}

export function DeliveryArtifactCard({
  sessionKey,
  turns,
  verifications,
  changedFileCount,
  onReviewDiff,
  onPreview
}: DeliveryArtifactCardProps) {
  let latestAcceptance: NonNullable<Turn["toolCalls"][number]["goalAcceptance"]> | undefined;
  for (let i = turns.length - 1; i >= 0 && !latestAcceptance; i--) {
    const calls = turns[i]!.toolCalls;
    for (let j = calls.length - 1; j >= 0; j--) {
      if (calls[j]!.goalAcceptance) {
        latestAcceptance = calls[j]!.goalAcceptance;
        break;
      }
    }
  }

  if (verifications.length === 0 && !latestAcceptance) return null;

  const latestVerify = verifications[0];
  const latestPerTarget: BrowserVerifySummary[] = [];
  const seenTargets = new Set<string>();
  for (const run of verifications) {
    const key = `${run.origin}|${(run.label || "").trim().toLowerCase()}`;
    if (seenTargets.has(key)) continue;
    seenTargets.add(key);
    latestPerTarget.push(run);
    if (latestPerTarget.length >= 3) break;
  }

  const allPassed =
    (!latestVerify || latestVerify.passed) &&
    (!latestAcceptance?.browserChecks || latestAcceptance.browserChecks.failed === 0);

  const shotItems: Array<{ url: string; alt: string; label: string }> = [];
  for (const run of latestPerTarget) {
    for (const r of run.results) {
      if (!r.screenshotFile) continue;
      const url = verifyArtifactUrl(sessionKey, r.screenshotFile);
      const label = `${r.route} · ${r.width}×${r.height} (${r.theme})`;
      shotItems.push({ url, alt: label, label });
      if (shotItems.length >= 6) break;
    }
    if (shotItems.length >= 6) break;
  }

  const lightboxItems: LightboxImageItem[] = shotItems.map((s) => ({
    src: s.url,
    alt: s.alt
  }));

  return (
    <div class="header-summary-section delivery-card" role="region" aria-label={uiText("交付证据卡")}>
      <div class="delivery-card-head">
        <h3>{uiText("交付证据卡")}</h3>
        <span class={`delivery-badge ${allPassed ? "is-pass" : "is-fail"}`}>
          {allPassed ? <CheckIcon size={12} /> : <AlertIcon size={12} />}
          <span>{allPassed ? uiText("已通过验收") : uiText("存在待修问题")}</span>
        </span>
      </div>

      <div class="delivery-metrics">
        {latestAcceptance ? (
          <>
            {latestAcceptance.commands > 0 ? (
              <span class="delivery-pill">
                {uiText("CLI 校验 {0}", latestAcceptance.commands)}
              </span>
            ) : null}
            {latestAcceptance.requirements > 0 ? (
              <span class="delivery-pill">
                {uiText("关联需求 {0}", latestAcceptance.requirements)}
              </span>
            ) : null}
            {latestAcceptance.browserChecks ? (
              <span class={`delivery-pill ${latestAcceptance.browserChecks.failed > 0 ? "is-fail" : "is-pass"}`}>
                {uiText(
                  "浏览器项 {0}/{1}",
                  latestAcceptance.browserChecks.passed,
                  latestAcceptance.browserChecks.total
                )}
              </span>
            ) : null}
          </>
        ) : null}
        {latestVerify ? (
          <>
            <span class={`delivery-pill ${latestVerify.consoleErrorCount > 0 ? "is-fail" : "is-pass"}`}>
              Console {latestVerify.consoleErrorCount}
            </span>
            <span class={`delivery-pill ${latestVerify.pageErrorCount > 0 ? "is-fail" : "is-pass"}`}>
              PageError {latestVerify.pageErrorCount}
            </span>
            <span class={`delivery-pill ${latestVerify.failedRequestCount > 0 ? "is-fail" : "is-pass"}`}>
              HTTP 4xx/5xx {latestVerify.failedRequestCount}
            </span>
            <span class={`delivery-pill ${latestVerify.maxOverflowPx > 2 ? "is-fail" : "is-pass"}`}>
              {uiText("溢出 {0}px", latestVerify.maxOverflowPx)}
            </span>
          </>
        ) : null}
      </div>

      {latestVerify && latestVerify.issues.length > 0 ? (
        <ul class="delivery-issues">
          {latestVerify.issues.slice(0, 4).map((issue, idx) => (
            <li key={idx}>{issue}</li>
          ))}
        </ul>
      ) : null}

      {shotItems.length > 0 ? (
        <div class="delivery-shots">
          {shotItems.map((shot, idx) => (
            <button
              key={shot.url}
              type="button"
              class="delivery-shot-btn"
              title={shot.label}
              onClick={() => onPreview(lightboxItems, idx)}
            >
              <img src={shot.url} alt={shot.alt} loading="lazy" />
              <span>{shot.label}</span>
            </button>
          ))}
        </div>
      ) : null}

      {changedFileCount > 0 ? (
        <button type="button" class="header-summary-row header-summary-link" onClick={onReviewDiff}>
          <GitBranchIcon size={13} />
          <span>{uiText("对照审查 {0} 个变更文件", changedFileCount)}</span>
        </button>
      ) : null}
    </div>
  );
}
