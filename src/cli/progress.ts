import {
  c,
  shouldUseColor,
  shouldUseTrueColor,
  truncateVisualEnd,
  visualWidth
} from "./format.js";

export interface ProgressStream {
  isTTY?: boolean;
  columns?: number;
  write(chunk: string): boolean;
}

export interface ProgressStepSpec {
  shortLabel?: string;
  label: string;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatByteRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0.1s";
  if (ms < 10_000) return `${Math.max(0.1, ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 1000)}s`;
}

function lerpChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * Math.max(0, Math.min(1, t)));
}

function barCellRgb(
  ratio: number,
  tone: "active" | "done" | "error",
  shimmerPhase: number
): [number, number, number] {
  if (tone === "error") {
    return [
      lerpChannel(239, 244, ratio),
      lerpChannel(68, 63, ratio),
      lerpChannel(68, 94, ratio)
    ];
  }
  if (tone === "done") {
    return [
      lerpChannel(20, 16, ratio),
      lerpChannel(184, 185, ratio),
      lerpChannel(166, 129, ratio)
    ];
  }
  // Sky-Cyan (#0ea5e9) -> Brand Teal (#14b8a6) -> Vibrant Emerald (#10b981)
  let r: number;
  let g: number;
  let b: number;
  if (ratio < 0.5) {
    const t = ratio * 2;
    r = lerpChannel(14, 20, t);
    g = lerpChannel(165, 184, t);
    b = lerpChannel(233, 166, t);
  } else {
    const t = (ratio - 0.5) * 2;
    r = lerpChannel(20, 16, t);
    g = lerpChannel(184, 185, t);
    b = lerpChannel(166, 129, t);
  }
  // Traveling specular shimmer wave while active
  const dist = Math.abs(ratio - shimmerPhase);
  if (dist < 0.18) {
    const boost = Math.cos((dist / 0.18) * (Math.PI / 2)) * 0.36;
    r = lerpChannel(r, 134, boost);
    g = lerpChannel(g, 247, boost);
    b = lerpChannel(b, 218, boost);
  }
  return [r, g, b];
}

export interface RenderBarOptions {
  tone?: "active" | "done" | "error";
  shimmerPhase?: number;
  trueColor?: boolean;
  color?: boolean;
}

/**
 * Renders a unified horizontal track using matching `U+2501` (`━` filled) and `U+2500` (`─` unfilled)
 * box-drawing glyphs: identical centerline & glyph pitch across every font, high contrast on both
 * dark and light terminal themes, and distinguishable by stroke weight even under `NO_COLOR`.
 */
export function renderBar(percent: number, width = 32, opts: RenderBarOptions = {}): string {
  const safeWidth = Math.max(8, Math.round(width));
  const clamped = Math.max(0, Math.min(100, percent));
  const tone = opts.tone ?? (clamped >= 100 ? "done" : "active");
  const useColor = opts.color ?? shouldUseColor();
  const useTrueColor = useColor && (opts.trueColor ?? shouldUseTrueColor());
  const shimmerPhase = opts.shimmerPhase ?? -1;

  const filledCells =
    clamped <= 0
      ? 0
      : clamped >= 100
        ? safeWidth
        : Math.max(1, Math.min(safeWidth - 1, Math.round((clamped / 100) * safeWidth)));
  const emptyCells = Math.max(0, safeWidth - filledCells);

  if (!useColor) {
    return `${"━".repeat(filledCells)}${"─".repeat(emptyCells)}`;
  }

  if (!useTrueColor) {
    const paintFn = tone === "error" ? c.err : tone === "done" ? c.ok : c.brand;
    const filledPart = filledCells > 0 ? paintFn("━".repeat(filledCells)) : "";
    const emptyPart = emptyCells > 0 ? c.muted("─".repeat(emptyCells)) : "";
    return `${filledPart}${emptyPart}`;
  }

  let out = "";
  const denom = Math.max(1, safeWidth - 1);
  for (let i = 0; i < filledCells; i++) {
    const [r, g, b] = barCellRgb(i / denom, tone, shimmerPhase);
    out += `\x1b[38;2;${r};${g};${b}m━`;
  }
  if (filledCells > 0) {
    out += "\x1b[0m";
  }
  if (emptyCells > 0) {
    out += c.muted("─".repeat(emptyCells));
  }
  return out;
}

export async function runWithSpinner<T>(
  label: string,
  task: () => Promise<T>,
  stream: ProgressStream = process.stdout
): Promise<T> {
  if (!stream.isTTY) {
    stream.write(`${c.muted(label)}\n`);
    return task();
  }
  const startedAt = Date.now();
  let frame = 0;
  const draw = () => {
    const glyph = c.brand(SPINNER_FRAMES[frame % SPINNER_FRAMES.length]!);
    frame++;
    const elapsed = Date.now() - startedAt;
    const suffix = elapsed >= 1500 ? ` ${c.muted(`(${formatElapsed(elapsed)})`)}` : "";
    stream.write(`\r\x1b[2K  ${glyph} ${c.muted(label)}${suffix}`);
  };
  draw();
  const timer = setInterval(draw, 80);
  timer.unref?.();
  try {
    return await task();
  } finally {
    clearInterval(timer);
    stream.write("\r\x1b[2K");
  }
}

type InternalStepState = {
  label: string;
  status: "pending" | "active" | "done" | "warn" | "error";
  metaText: string;
  startedAt: number;
};

export interface TerminalProgressOptions {
  totalSteps?: number;
  title?: string;
  doneTitle?: string;
  failTitle?: string;
  steps?: readonly ProgressStepSpec[];
  stream?: ProgressStream;
}

/**
 * Left-Spine Timeline HUD progress renderer for `piw update`.
 * - Uses an open-right vertical box-drawing spine (`╭ │ ├ ╰`): zero right-border alignment drift
 *   across any CJK / Latin / symbol fallback font combination, while preventing line wraps on
 *   narrow terminals.
 * - Non-TTY (CI / pipes): emits clean line-by-line milestones with zero `\r` or cursor codes.
 */
export class TerminalProgress {
  private readonly stream: ProgressStream;
  private readonly totalSteps: number;
  private readonly title: string;
  private readonly doneTitle: string;
  private readonly failTitle: string;
  private readonly steps: InternalStepState[];
  private readonly startedAt = Date.now();

  private activeIdx = -1;
  private targetPercent = 0;
  private displayPercent = 0;
  private spinnerIdx = 0;
  private shimmerTick = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private renderedLineCount = 0;
  private cursorHidden = false;
  private settled = false;
  private lastNonTtyBucket = -1;

  // Live download throughput estimator (exponential moving average)
  private lastBytes = 0;
  private lastBytesAt = 0;
  private smoothedRate = 0;

  private readonly onProcessExit = () => {
    if (this.cursorHidden && this.stream.isTTY) {
      try {
        this.stream.write("\x1b[?25h");
      } catch {}
      this.cursorHidden = false;
    }
  };

  constructor(options: TerminalProgressOptions) {
    const count = Math.max(1, options.steps?.length ?? options.totalSteps ?? 4);
    this.totalSteps = count;
    this.stream = options.stream ?? process.stdout;
    this.title = options.title ?? "正在升级 Pi Studio";
    this.doneTitle = options.doneTitle ?? "Pi Studio 升级完成";
    this.failTitle = options.failTitle ?? "Pi Studio 更新中断";
    this.steps = Array.from({ length: count }, (_, idx) => {
      const spec = options.steps?.[idx];
      return {
        label: spec?.label ?? `阶段 ${idx + 1}`,
        status: "pending",
        metaText: "",
        startedAt: 0
      };
    });
  }

  get currentPercent(): number {
    return this.targetPercent;
  }

  startStep(stepIndex: number, label: string, initialPercent?: number, detail = ""): void {
    const idx = Math.max(0, Math.min(this.totalSteps - 1, stepIndex - 1));
    this.activeIdx = idx;
    this.lastNonTtyBucket = -1;
    this.lastBytes = 0;
    this.lastBytesAt = 0;
    this.smoothedRate = 0;

    const entry = this.steps[idx]!;
    if (label) entry.label = label;
    entry.status = "active";
    entry.startedAt = Date.now();
    entry.metaText = detail;

    if (typeof initialPercent === "number" && Number.isFinite(initialPercent)) {
      this.targetPercent = Math.max(this.targetPercent, Math.min(99, Math.round(initialPercent)));
      this.displayPercent = Math.max(
        this.displayPercent,
        this.targetPercent - (this.timer ? 2 : 0)
      );
    }

    if (this.stream.isTTY) {
      this.ensureTimer();
      this.renderTtyTimeline("active");
    } else {
      const suffix = detail ? ` (${detail})` : "";
      this.stream.write(`[${idx + 1}/${this.totalSteps}] ${entry.label}…${suffix}\n`);
    }
  }

  update(patch: { percent?: number; detail?: string; downloadedBytes?: number }): void {
    if (typeof patch.percent === "number" && Number.isFinite(patch.percent)) {
      this.targetPercent = Math.max(this.targetPercent, Math.min(99, Math.round(patch.percent)));
      if (this.targetPercent > this.displayPercent) {
        this.displayPercent = Math.max(
          this.displayPercent,
          this.targetPercent - (this.timer ? 2 : 0)
        );
      }
    }

    if (typeof patch.downloadedBytes === "number" && patch.downloadedBytes >= 0) {
      const now = Date.now();
      if (this.lastBytesAt > 0 && now > this.lastBytesAt && patch.downloadedBytes >= this.lastBytes) {
        const dtSec = (now - this.lastBytesAt) / 1000;
        if (dtSec >= 0.04) {
          const instRate = (patch.downloadedBytes - this.lastBytes) / dtSec;
          this.smoothedRate =
            this.smoothedRate > 0 ? this.smoothedRate * 0.65 + instRate * 0.35 : instRate;
          this.lastBytes = patch.downloadedBytes;
          this.lastBytesAt = now;
        }
      } else if (this.lastBytesAt === 0) {
        this.lastBytes = patch.downloadedBytes;
        this.lastBytesAt = now;
      }
    }

    const active = this.activeIdx >= 0 ? this.steps[this.activeIdx] : undefined;
    if (active && patch.detail !== undefined) {
      active.metaText = patch.detail;
    }

    if (this.stream.isTTY) {
      this.renderTtyTimeline("active");
    } else if (typeof patch.percent === "number") {
      const bucket = Math.floor(this.targetPercent / 25);
      if (bucket > 0 && bucket < 4 && bucket > this.lastNonTtyBucket) {
        this.lastNonTtyBucket = bucket;
        const detail = active?.metaText;
        const suffix = detail ? ` (${detail})` : "";
        this.stream.write(`  ↳ 进度 ${this.targetPercent}%${suffix}\n`);
      }
    }
  }

  completeStep(summary?: string, meta?: string, level: "ok" | "warn" = "ok"): void {
    const idx = this.activeIdx >= 0 ? this.activeIdx : 0;
    const entry = this.steps[idx]!;
    const elapsed = formatElapsed(Date.now() - (entry.startedAt || this.startedAt));
    if (summary) entry.label = summary;
    entry.status = level === "warn" ? "warn" : "done";
    entry.metaText = meta ? `${meta} · ${elapsed}` : elapsed;
    this.smoothedRate = 0;

    if (this.stream.isTTY) {
      this.renderTtyTimeline("active");
    } else {
      const icon = level === "warn" ? c.warn("!") : c.ok("✓");
      const stepTag = c.muted(`[${idx + 1}/${this.totalSteps}]`);
      this.stream.write(`  ${icon} ${stepTag} ${entry.label} ${c.muted(`(${entry.metaText})`)}\n`);
    }
  }

  failStep(reason?: string): void {
    const idx = this.activeIdx >= 0 ? this.activeIdx : 0;
    const entry = this.steps[idx]!;
    const elapsed = formatElapsed(Date.now() - (entry.startedAt || this.startedAt));
    if (reason) entry.label = reason;
    entry.status = "error";
    entry.metaText = elapsed;
    for (let i = idx + 1; i < this.steps.length; i++) {
      if (this.steps[i]!.status === "pending") {
        this.steps[i]!.metaText = "已跳过";
      }
    }
    this.smoothedRate = 0;
    this.displayPercent = this.targetPercent;
    this.stopTimer();

    if (this.stream.isTTY) {
      this.renderTtyTimeline("error");
      this.restoreCursor();
      this.renderedLineCount = 0;
      this.settled = true;
    } else {
      const stepTag = c.muted(`[${idx + 1}/${this.totalSteps}]`);
      this.stream.write(`  ${c.err("✗")} ${stepTag} ${c.err(entry.label)} ${c.muted(`(${elapsed})`)}\n`);
      this.settled = true;
    }
  }

  finish(summary?: string): void {
    this.stopTimer();
    this.targetPercent = 100;
    this.displayPercent = 100;
    this.smoothedRate = 0;
    const finalTitle = summary || this.doneTitle;

    if (this.stream.isTTY) {
      this.renderTtyTimeline("done", finalTitle);
      this.restoreCursor();
      this.renderedLineCount = 0;
      this.settled = true;
    } else {
      const totalElapsed = formatElapsed(Date.now() - this.startedAt);
      this.stream.write(`[100%] ${finalTitle} (${totalElapsed})\n`);
      this.settled = true;
    }
  }

  stop(): void {
    this.stopTimer();
    this.restoreCursor();
    if (!this.settled) {
      this.renderedLineCount = 0;
      this.settled = true;
    }
  }

  private ensureTimer(): void {
    if (this.timer || !this.stream.isTTY) return;
    if (!this.cursorHidden) {
      this.stream.write("\x1b[?25l");
      this.cursorHidden = true;
      process.once("exit", this.onProcessExit);
    }
    this.timer = setInterval(() => {
      this.spinnerIdx = (this.spinnerIdx + 1) % SPINNER_FRAMES.length;
      this.shimmerTick = (this.shimmerTick + 1) % 36;
      if (this.displayPercent < this.targetPercent) {
        const diff = this.targetPercent - this.displayPercent;
        this.displayPercent =
          diff < 0.25 ? this.targetPercent : this.displayPercent + diff * 0.35;
      }
      this.renderTtyTimeline("active");
    }, 65);
    this.timer.unref?.();
  }

  private stopTimer(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private restoreCursor(): void {
    process.off("exit", this.onProcessExit);
    if (!this.cursorHidden || !this.stream.isTTY) return;
    this.stream.write("\x1b[?25h");
    this.cursorHidden = false;
  }

  private renderTtyTimeline(tone: "active" | "done" | "error", customTitle?: string): void {
    if (!this.stream.isTTY) return;
    const cols = Math.max(44, this.stream.columns ?? 80);
    const maxLineCols = cols - 2;
    const spinnerGlyph = SPINNER_FRAMES[this.spinnerIdx % SPINNER_FRAMES.length]!;
    const shimmerPhase = (this.shimmerTick / 35) * 1.36 - 0.18;

    const spinePaint =
      tone === "done" ? c.ok : tone === "error" ? c.err : c.muted;

    // 1. Header line (`  ╭  π 正在升级 Pi Studio  v0.30.0 › v0.30.1`)
    const rawHeading =
      tone === "done"
        ? `✓ ${customTitle || this.doneTitle}`
        : tone === "error"
          ? `✗ ${customTitle || this.failTitle}`
          : `π ${customTitle || this.title}`;
    const clampedHeading = truncateVisualEnd(rawHeading, Math.max(16, maxLineCols - 6));
    const paintedHeading =
      tone === "done"
        ? c.ok(c.bold(clampedHeading))
        : tone === "error"
          ? c.err(c.bold(clampedHeading))
          : `${c.brand(c.bold("π"))}${c.bold(clampedHeading.slice(1))}`;
    const headerLine = `  ${spinePaint("╭")}  ${paintedHeading}`;

    // 2. Unified horizontal progress rail (`  ├  ━━━━━━━━━━──────────  48% · 2.1 MB/s`)
    const totalElapsed = formatElapsed(Date.now() - this.startedAt);
    const rateText = tone === "active" && this.smoothedRate > 0 ? formatByteRate(this.smoothedRate) : "";
    const metaBadge =
      tone === "done"
        ? `总耗时 ${totalElapsed}`
        : rateText || `已耗时 ${totalElapsed}`;
    const pctNum = tone === "done" ? 100 : Math.round(this.displayPercent);
    const pctStr = `${pctNum}%`;
    const paintedPct =
      tone === "done"
        ? c.ok(c.bold(pctStr))
        : tone === "error"
          ? c.err(c.bold(pctStr))
          : c.bold(pctStr);

    const barWidth = Math.max(14, Math.min(36, maxLineCols - 26));
    const barVisual = renderBar(tone === "done" ? 100 : this.displayPercent, barWidth, {
      tone,
      shimmerPhase
    });
    const barLine = `  ${spinePaint("├")}  ${barVisual}  ${paintedPct} ${c.muted(`· ${metaBadge}`)}`;

    // 3. Stage timeline rows (`  ├  ✓ ...` .. `  ╰  ◦ ...`)
    const stageLines: string[] = [];
    for (let i = 0; i < this.steps.length; i++) {
      const s = this.steps[i]!;
      const isLast = i === this.steps.length - 1;
      const joint = spinePaint(isLast ? "╰" : "├");

      let icon: string;
      if (s.status === "done") icon = c.ok("✓");
      else if (s.status === "warn") icon = c.warn("!");
      else if (s.status === "error") icon = c.err("✗");
      else if (s.status === "active") icon = c.brand(spinnerGlyph);
      else icon = c.muted("-");

      const liveStepElapsed =
        s.status === "active" && s.startedAt > 0 && Date.now() - s.startedAt >= 1200
          ? formatElapsed(Date.now() - s.startedAt)
          : "";
      const rawMeta =
        s.status === "active"
          ? s.metaText && liveStepElapsed && !s.metaText.includes("/")
            ? `${s.metaText} · ${liveStepElapsed}`
            : s.metaText || liveStepElapsed
          : s.metaText;

      // Prevent line wrap on narrow terminals before applying ANSI colors
      const availForText = Math.max(16, maxLineCols - 8);
      let labelText = s.label;
      let metaText = rawMeta;
      if (metaText && visualWidth(labelText) + 3 + visualWidth(metaText) > availForText) {
        const metaBudget = Math.min(visualWidth(metaText), Math.max(8, Math.floor(availForText * 0.42)));
        metaText = truncateVisualEnd(metaText, metaBudget);
        const labelBudget = Math.max(8, availForText - 3 - visualWidth(metaText));
        labelText = truncateVisualEnd(labelText, labelBudget);
      } else if (!metaText && visualWidth(labelText) > availForText) {
        labelText = truncateVisualEnd(labelText, availForText);
      }

      const paintedLabel =
        s.status === "active"
          ? c.bold(labelText)
          : s.status === "error"
            ? c.err(labelText)
            : s.status === "pending"
              ? c.muted(labelText)
              : labelText;

      const paintedMeta = !metaText
        ? ""
        : s.status === "active"
          ? `  ${c.brand(metaText)}`
          : s.status === "error"
            ? `  ${c.err(metaText)}`
            : s.status === "warn"
              ? `  ${c.warn(metaText)}`
              : `  ${c.muted(metaText)}`;

      stageLines.push(`  ${joint}  ${icon} ${paintedLabel}${paintedMeta}`);
    }

    const spacerLine = `  ${spinePaint("│")}`;
    const frameLines = [
      headerLine,
      spacerLine,
      barLine,
      spacerLine,
      ...stageLines
    ];

    let payload = "";
    if (this.renderedLineCount > 0) {
      payload += `\x1b[${this.renderedLineCount}A`;
    }
    for (const line of frameLines) {
      payload += `\r\x1b[2K${line}\n`;
    }
    if (this.renderedLineCount > frameLines.length) {
      const extra = this.renderedLineCount - frameLines.length;
      for (let i = 0; i < extra; i++) {
        payload += "\r\x1b[2K\n";
      }
      payload += `\x1b[${extra}A`;
    }
    this.renderedLineCount = frameLines.length;
    this.stream.write(payload);
  }
}
