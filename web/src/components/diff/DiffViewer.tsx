import type { DiffLayerKind, DiffLayerPayload } from "@shared/types";
import type { ComponentChildren } from "preact";
import { memo } from "preact/compat";
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import type { ReviewFinding, ReviewFindingStatus } from "@shared/types";
import { serverText, uiText, useLanguage } from "../../lib/i18n";
import { ActionMenu } from "../ActionMenu";
import { Select } from "../Select";
import { DiffComments, layerDisplayLabel, type DiffCommentsState, type ReviewComment } from "../DiffComments";
import { computeIntralineDiff, type InlineDiffSegment } from "./diff-intraline";
import {
  buildDiffChangeBlocks,
  buildSplitRows,
  detectSingleSidedDiff,
  parseDiffLines,
  splitDiffPrefix,
  type DiffChangeBlock,
  type DiffLineRange,
  type ParsedDiffLine
} from "./diff-parse";
import {
  canSyntaxHighlightDiff,
  languageFromFilePath,
  renderHighlightedDiffCode,
  useDiffHighlighter
} from "./diff-syntax";
import "../../styles/diff.css";

const DIFF_VIEW_STORAGE_KEY = "pi-web-diff-view-mode";
const DIFF_FULL_CONTEXT_STORAGE_KEY = "pi-web-diff-full-context";
const CONTEXT_COLLAPSE_THRESHOLD = 8;
const CONTEXT_VISIBLE_EDGE = 3;
const MAX_INTRALINE_PAIR_BLOCK = 24;

export type DiffViewMode = "unified" | "split";

function readStoredDiffViewMode(): DiffViewMode {
  try {
    return localStorage.getItem(DIFF_VIEW_STORAGE_KEY) === "unified" ? "unified" : "split";
  } catch {
    return "split";
  }
}

function writeStoredDiffViewMode(mode: DiffViewMode): void {
  try {
    localStorage.setItem(DIFF_VIEW_STORAGE_KEY, mode);
  } catch {
    // Storage optional.
  }
}

export function readStoredDiffFullContext(): boolean {
  try {
    return localStorage.getItem(DIFF_FULL_CONTEXT_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeStoredDiffFullContext(full: boolean): void {
  try {
    localStorage.setItem(DIFF_FULL_CONTEXT_STORAGE_KEY, full ? "1" : "0");
  } catch {
    // Storage optional.
  }
}

type Intraline = { cls: string; segments: InlineDiffSegment[] };

function renderSegments({ cls, segments }: Intraline): ComponentChildren {
  return segments.map((seg, idx) => seg.changed ? <mark key={idx} class={cls}>{seg.text}</mark> : seg.text);
}

interface DiffInputLike {
  diff: string;
  fingerprint?: string;
  layers?: DiffLayerPayload[];
  isBinary: boolean;
  tooLarge?: boolean;
  truncated?: boolean;
  fullContextUnavailable?: boolean;
}

interface ResolvedLayerBlock {
  layer: DiffLayerKind;
  fingerprint?: string;
  diffVersion?: string;
  hunkIds?: string[];
  truncated?: boolean;
  diff: string;
  lines: ParsedDiffLine[];
  changes: DiffChangeBlock[];
}

function resolveLayerBlocks(diff: DiffInputLike, source: string): ResolvedLayerBlock[] {
  const fallbackLayer: DiffLayerKind = source === "session" ? "session" : source === "git" ? "git-unstaged" : "turn";
  const layers = Array.isArray(diff.layers) && diff.layers.length > 0 ? diff.layers : [{ layer: fallbackLayer, ...diff }];
  return layers.filter((item) => item.diff.trim()).map((item) => {
    const lines = parseDiffLines(item.diff);
    return { ...item, lines, changes: buildDiffChangeBlocks(lines) };
  });
}

function computeUnifiedSegments(lines: readonly ParsedDiffLine[]) {
  const intralineByIdx = new Map<number, Intraline>();
  let i = 0;
  while (i < lines.length) {
    const dels: number[] = [];
    while (i < lines.length && lines[i]!.cls === "diff-del") dels.push(i++);
    const adds: number[] = [];
    while (i < lines.length && lines[i]!.cls === "diff-add") adds.push(i++);
    const pairCount = Math.min(dels.length, adds.length);
    if (pairCount > 0 && pairCount <= MAX_INTRALINE_PAIR_BLOCK) {
      for (let k = 0; k < pairCount; k++) {
        const dIdx = dels[k]!;
        const aIdx = adds[k]!;
        const intra = computeIntralineDiff(splitDiffPrefix(lines[dIdx]!).code, splitDiffPrefix(lines[aIdx]!).code);
        if (intra) {
          intralineByIdx.set(dIdx, { cls: "wb-diff-inline-del", segments: intra.oldSegments });
          intralineByIdx.set(aIdx, { cls: "wb-diff-inline-add", segments: intra.newSegments });
        }
      }
    }
    if (dels.length === 0 && adds.length === 0) i++;
  }
  return intralineByIdx;
}

type UnifiedRenderEntry =
  | { kind: "line"; row: ParsedDiffLine; idx: number }
  | { kind: "collapsed"; key: string; count: number };

function buildCollapsibleUnifiedEntries(
  lines: readonly ParsedDiffLine[],
  changeKey: string,
  expandedKeys: ReadonlySet<string>,
  oldLine?: number,
  disableCollapse = false
): UnifiedRenderEntry[] {
  const entries: UnifiedRenderEntry[] = [];
  const refNumber = String(oldLine);
  const addLine = (idx: number) => entries.push({ kind: "line", row: lines[idx]!, idx });
  if (disableCollapse) {
    for (let k = 0; k < lines.length; k++) addLine(k);
    return entries;
  }
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.cls !== "diff-ctx") {
      addLine(i++);
      continue;
    }
    const start = i;
    let containsRef = false;
    while (i < lines.length && lines[i]!.cls === "diff-ctx") {
      if (lines[i]!.oldNo === refNumber) containsRef = true;
      i++;
    }
    const collapseKey = `${changeKey}:ctx-${start}`;
    if (i - start > CONTEXT_COLLAPSE_THRESHOLD && !expandedKeys.has(collapseKey) && !containsRef) {
      for (let k = start; k < start + CONTEXT_VISIBLE_EDGE; k++) addLine(k);
      entries.push({ kind: "collapsed", key: collapseKey, count: i - start - 2 * CONTEXT_VISIBLE_EDGE });
      for (let k = i - CONTEXT_VISIBLE_EDGE; k < i; k++) addLine(k);
    } else {
      for (let k = start; k < i; k++) addLine(k);
    }
  }
  return entries;
}

function formatRange(range: DiffLineRange | undefined): string {
  if (!range?.count) return "—";
  return range.count === 1 ? String(range.start) : `${range.start}–${range.start + range.count - 1}`;
}

function displayLineRange(change: DiffChangeBlock, side: "old" | "new"): string {
  if (change.hunk) return formatRange(change.hunk[side]);
  const key = side === "old" ? "oldNo" : "newNo";
  let first = 0;
  let last = 0;
  for (const row of change.lines) {
    if (!row[key]) continue;
    last = Number(row[key]);
    if (!first) first = last;
  }
  return formatRange(first ? { start: first, count: last - first + 1 } : undefined);
}

export const DiffViewer = memo(function DiffViewer({
  diff, path, source, review, verify, onAdd, oldLine, note, emptyMessage, onLoadContextSlice, onHunkAction, hunkBusy, fullContext = false, onToggleFullContext, aiFindings, onFixAiFinding, onUpdateAiFindingStatus
}: {
  diff: DiffInputLike;
  path: string;
  source: string;
  oldLine?: number;
  review: DiffCommentsState;
  verify: (notes: ReviewComment[]) => Promise<Map<string, "changed" | "unavailable">>;
  onAdd?: (message: string, onApplied?: () => void) => void;
  note?: string;
  emptyMessage?: string;
  onLoadContextSlice?: (startLine: number, endLine: number) => Promise<string[] | null>;
  onHunkAction?: (layer: "git-staged" | "git-unstaged", diffVersion: string, hunkId: string) => Promise<void>;
  hunkBusy?: boolean;
  fullContext?: boolean;
  onToggleFullContext?: (next: boolean) => void;
  aiFindings?: readonly ReviewFinding[];
  onFixAiFinding?: (finding: ReviewFinding) => void;
  onUpdateAiFindingStatus?: (findingId: string, status: ReviewFindingStatus) => void;
}) {
  useLanguage();
  const viewerId = useId();
  const previewNote = note || (diff.tooLarge
    ? serverText("文件体积或变更规模超过单文件 Diff 上限（512 KB / 10,000 行），已跳过文本预览。")
    : undefined);
  const scrollRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const patchDialog = useRef<HTMLDialogElement>(null);
  const [patchOpen, setPatchOpen] = useState(false);
  const referenceRow = useRef<HTMLDivElement>(null);
  const [viewMode, setViewMode] = useState<DiffViewMode>(readStoredDiffViewMode);
  const [narrowPane, setNarrowPane] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [jumpTarget, setJumpTarget] = useState("");
  const [expandedCtx, setExpandedCtx] = useState<Set<string>>(() => new Set());
  const [fetchedSlices, setFetchedSlices] = useState<Record<string, string[]>>({});
  const [loadingSliceKey, setLoadingSliceKey] = useState("");

  const blocks = useMemo(() => resolveLayerBlocks(diff, source), [diff, source]);
  const singleSidedKind = useMemo(() => detectSingleSidedDiff(blocks), [blocks]);
  const effectiveMode: DiffViewMode = narrowPane || singleSidedKind !== null ? "unified" : viewMode;

  const { findingsByLine, unanchoredFindings } = useMemo(() => {
    const byLine = new Map<number, ReviewFinding[]>();
    const unanchored: ReviewFinding[] = [];
    if (!aiFindings || aiFindings.length === 0) return { findingsByLine: byLine, unanchoredFindings: unanchored };
    const visibleNewLines = new Set<number>();
    for (const block of blocks) {
      for (const row of block.lines) {
        const n = Number(row.newNo);
        if (Number.isFinite(n) && n > 0) visibleNewLines.add(n);
      }
    }
    for (const f of aiFindings) {
      if (f.status === "dismissed") continue;
      if (visibleNewLines.has(f.line)) {
        const list = byLine.get(f.line) ?? [];
        list.push(f);
        byLine.set(f.line, list);
      } else {
        unanchored.push(f);
      }
    }
    return { findingsByLine: byLine, unanchoredFindings: unanchored };
  }, [aiFindings, blocks]);

  const renderAiFindingCard = (f: ReviewFinding) => (
    <div key={f.id} class={`wb-ai-finding-card is-${f.severity.toLowerCase()}${f.status === "fixed" ? " is-fixed" : ""}`} data-finding-id={f.id}>
      <div class="wb-ai-finding-head">
        <span class={`wb-ai-finding-sev is-${f.severity.toLowerCase()}`}>{f.severity}</span>
        <span class="wb-ai-finding-cat">{f.category}</span>
        <strong class="wb-ai-finding-title">{f.title}</strong>
        <span class="wb-ai-finding-loc num">L{f.line}{f.endLine && f.endLine > f.line ? `–${f.endLine}` : ""}</span>
      </div>
      <p class="wb-ai-finding-detail">{f.detail}</p>
      {f.suggestion ? (
        <p class="wb-ai-finding-suggestion">
          <span>{uiText("建议：")}</span>{f.suggestion}
        </p>
      ) : null}
      <div class="wb-ai-finding-actions">
        {onFixAiFinding ? (
          <button
            type="button"
            class="btn-secondary btn-xs"
            onClick={() => onFixAiFinding(f)}
          >
            {uiText("交给 Agent 修复")}
          </button>
        ) : null}
        {onUpdateAiFindingStatus ? (
          <button
            type="button"
            class="btn-ghost-sm"
            onClick={() => onUpdateAiFindingStatus(f.id, f.status === "dismissed" ? "open" : "dismissed")}
          >
            {uiText("忽略")}
          </button>
        ) : null}
      </div>
    </div>
  );
  useEffect(() => {
    setExpandedCtx(new Set());
    setFetchedSlices({});
    setLoadingSliceKey("");
  }, [diff, path, source]);

  useEffect(() => {
    setJumpTarget("");
    if (patchDialog.current?.open) patchDialog.current.close();
    if (!oldLine && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [path, source, oldLine]);

  useEffect(() => {
    referenceRow.current?.scrollIntoView?.({ block: "center" });
  }, [diff, oldLine, effectiveMode]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => setNarrowPane(el.clientWidth > 0 && el.clientWidth < 600);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { lineCount, additions, deletions } = useMemo(() => {
    let lineCount = 0, additions = 0, deletions = 0;
    for (const block of blocks) {
      lineCount += block.lines.length;
      for (const row of block.lines) {
        if (row.cls === "diff-add") additions++;
        if (row.cls === "diff-del") deletions++;
      }
    }
    return { lineCount, additions, deletions };
  }, [blocks]);
  const changeCount = blocks.reduce((acc, b) => acc + b.changes.length, 0);
  const language = useMemo(() => languageFromFilePath(path), [path]);
  const syntaxEligible = canSyntaxHighlightDiff(lineCount, diff.diff.length, diff.truncated);
  const lowlightReady = useDiffHighlighter(language, syntaxEligible);
  const unifiedSegments = useMemo(() => effectiveMode === "unified"
    ? blocks.map((b) => b.changes.map((change) => computeUnifiedSegments(change.lines)))
    : [], [blocks, effectiveMode]);

  const headingId = (number: number) => `${viewerId}-change-${number}`;
  const jumpToChange = (number: number) => {
    const scroller = scrollRef.current;
    const heading = document.getElementById(headingId(number));
    if (!scroller || !heading) return;
    const delta = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += delta - (toolbarRef.current?.offsetHeight ?? 0) - 8;
    heading.focus({ preventScroll: true });
  };

  const lineNumberButton = (row: ParsedDiffLine, side: "old" | "new", block: ResolvedLayerBlock) => {
    const n = side === "old" ? row.oldNo : row.newNo;
    const cls = `wb-line-no wb-diff-${side}-no`;
    if (!onAdd || !/^\d+$/.test(n)) return <span class={cls}>{n}</span>;
    return (
      <button
        type="button"
        class={`${cls} wb-comment-line`}
        aria-label={uiText(side === "old" ? "批注旧版第 {0} 行" : "批注新版第 {0} 行", n)}
        data-tooltip={uiText("添加行批注")}
        onClick={() => {
          const id = review.select({
            path, source, layer: block.layer,
            ...(block.fingerprint ? { fingerprint: block.fingerprint } : {}),
            side, line: n, code: row.text
          });
          requestAnimationFrame(() => document.getElementById("review-" + id)?.focus());
        }}
      >{n}</button>
    );
  };

  const renderCodeCell = (row: ParsedDiffLine, cls: string, override?: Intraline) => (
    <>
      <span class="wb-diff-prefix" aria-hidden="true">
        {row.cls === "diff-add" ? "+" : row.cls === "diff-del" ? "−" : ""}
      </span>
      <span class={cls}>
        {override ? renderSegments(override) : renderHighlightedDiffCode(splitDiffPrefix(row).code, language, syntaxEligible, lowlightReady)}
      </span>
    </>
  );

  const renderUnifiedLine = (row: ParsedDiffLine, idx: number, block: ResolvedLayerBlock, intra?: Intraline) => {
    if (row.noNewline) return <div key={idx} class="wb-diff-line-note">{uiText("文件末尾无换行符")}</div>;
    const isRef = Boolean(oldLine && (row.oldNo === String(oldLine) || row.newNo === String(oldLine)));
    const newLineNum = Number(row.newNo);
    const anchored = Number.isFinite(newLineNum) && newLineNum > 0 ? findingsByLine.get(newLineNum) : undefined;
    const lineNode = (
      <div
        key={idx}
        ref={isRef ? referenceRow : undefined}
        class={`wb-diff-line ${row.cls}${singleSidedKind ? " is-single-gutter" : ""}${isRef ? " is-reference-line" : ""}${anchored ? " has-ai-finding" : ""}`}
      >
        {singleSidedKind !== "added" ? lineNumberButton(row, "old", block) : null}
        {singleSidedKind !== "deleted" ? lineNumberButton(row, "new", block) : null}
        {renderCodeCell(row, "wb-line-code", intra)}
      </div>
    );
    if (!anchored || anchored.length === 0) return lineNode;
    return (
      <div key={idx} class="wb-diff-line-with-findings">
        {lineNode}
        <div class="wb-ai-finding-inline-slot">
          {anchored.map(renderAiFindingCard)}
        </div>
      </div>
    );
  };

  const renderSplitCell = (row: ParsedDiffLine | null, side: "old" | "new", block: ResolvedLayerBlock, intra?: Intraline) => (
    <div class={`wb-diff-split-cell ${row?.cls ?? "is-empty"}`}>
      {row ? lineNumberButton(row, side, block) : <span class={`wb-line-no wb-diff-${side}-no`} />}
      {row ? renderCodeCell(row, "wb-diff-split-code", intra) : null}
    </div>
  );

  const renderSplit = (change: DiffChangeBlock, block: ResolvedLayerBlock) => (
    <div class="wb-diff-split-viewer">
      {buildSplitRows(change.lines).map((entry, idx) => {
        if (entry.kind === "banner") return <div key={idx} class="wb-diff-line-note">{uiText("文件末尾无换行符")}</div>;
        const left = entry.kind === "context" ? entry.row : entry.left;
        const right = entry.kind === "context" ? entry.row : entry.right;
        const intra = entry.kind === "pair" && left && right
          ? computeIntralineDiff(splitDiffPrefix(left).code, splitDiffPrefix(right).code) : null;
        const isRef = Boolean(oldLine && (left?.oldNo === String(oldLine) || right?.newNo === String(oldLine)));
        const rightLineNum = Number(right?.newNo);
        const anchored = Number.isFinite(rightLineNum) && rightLineNum > 0 ? findingsByLine.get(rightLineNum) : undefined;
        const rowNode = (
          <div key={idx} ref={isRef ? referenceRow : undefined} class={`wb-diff-split-row${isRef ? " is-reference-line" : ""}`}>
            {renderSplitCell(left, "old", block, intra ? { cls: "wb-diff-inline-del", segments: intra.oldSegments } : undefined)}
            {renderSplitCell(right, "new", block, intra ? { cls: "wb-diff-inline-add", segments: intra.newSegments } : undefined)}
          </div>
        );
        if (!anchored || anchored.length === 0) return rowNode;
        return (
          <div key={idx} class="wb-diff-line-with-findings">
            {rowNode}
            <div class="wb-ai-finding-inline-slot">
              {anchored.map(renderAiFindingCard)}
            </div>
          </div>
        );
      })}
    </div>
  );

  const renderHunkButton = ({ layer, diffVersion, hunkIds }: ResolvedLayerBlock, change: DiffChangeBlock) => {
    const hunkId = change.hunk && hunkIds?.[change.hunk.index];
    if (fullContext || !onHunkAction || !hunkId || !diffVersion || (layer !== "git-staged" && layer !== "git-unstaged")) return null;
    const isStaged = layer === "git-staged";
    return (
      <button
        type="button"
        class="wb-hunk-action-btn"
        disabled={hunkBusy}
        onClick={() => void onHunkAction(layer, diffVersion, hunkId)}
        data-tooltip={isStaged ? uiText("仅取消暂存此 Hunk") : uiText("仅暂存此 Hunk")}
      >{isStaged ? uiText("− 取消暂存块") : uiText("+ 暂存此块")}</button>
    );
  };

  const renderGap = (previous: DiffChangeBlock | undefined, change: DiffChangeBlock, key: string) => {
    if (!onLoadContextSlice || !previous?.hunk || !change.hunk || effectiveMode === "split") return null;
    const prevRange = previous.hunk.new;
    const nextRange = change.hunk.new;
    const gapStart = prevRange.start + Math.max(1, prevRange.count);
    const gapEnd = Math.min(nextRange.start - (nextRange.count ? 1 : 0), gapStart + 19);
    if (prevRange.start === 0 || gapEnd < gapStart) return null;
    const loaded = fetchedSlices[key];
    if (loaded) {
      return loaded.map((code, offset) => (
        <div key={offset} class="wb-diff-line diff-ctx">
          <span class="wb-line-no wb-diff-old-no" />
          <span class="wb-line-no wb-diff-new-no">{gapStart + offset}</span>
          {renderCodeCell({ cls: "diff-ctx", oldNo: "", newNo: "", text: code }, "wb-line-code")}
        </div>
      ));
    }
    return (
      <div class="wb-diff-context-expander">
        <button
          type="button"
          class="wb-diff-expand-btn"
          disabled={Boolean(loadingSliceKey)}
          onClick={async () => {
            if (loadingSliceKey) return;
            setLoadingSliceKey(key);
            try {
              const slice = await onLoadContextSlice(gapStart, gapEnd);
              if (slice?.length) setFetchedSlices((prev) => ({ ...prev, [key]: slice }));
            } finally {
              setLoadingSliceKey("");
            }
          }}
        >{loadingSliceKey === key ? uiText("加载上下文…") : uiText("展开前 {0} 行源文件上下文", gapEnd - gapStart + 1)}</button>
      </div>
    );
  };

  const showLayerHeaders = blocks.length > 1 || source === "git";
  const openPatch = () => {
    patchDialog.current?.showModal();
    setPatchOpen(true);
  };
  let changeNumber = 0;
  return (
    <div ref={scrollRef} class="wb-preview-scroll wb-review-scroll">
      {!diff.isBinary && changeCount > 0 ? (
        <div ref={toolbarRef} class="wb-diff-toolbar">
          <div class="wb-diff-toolbar-meta">
            <span>{fullContext && !diff.fullContextUnavailable && changeCount === 1 && !singleSidedKind ? uiText("完整文件对比") : uiText("{0} 个变更块", changeCount)}</span>
            <span class="wb-diff-stat" role="img" aria-label={uiText("新增 {0} 行，删除 {1} 行", additions, deletions)}>
              <span class="wb-diff-stat-add" aria-hidden="true">+{additions}</span>
              <span class="wb-diff-stat-del" aria-hidden="true">−{deletions}</span>
            </span>
            {singleSidedKind === "added" ? <span>{uiText("新增文件 · 单栏")}</span> : null}
            {singleSidedKind === "deleted" ? <span>{uiText("删除文件 · 单栏")}</span> : null}
            {!syntaxEligible ? <span>{uiText("大差异已降级纯文本")}</span> : null}
            {narrowPane && !singleSidedKind && viewMode === "split" ? <span>{uiText("窄视口已切换单栏")}</span> : null}
          </div>
          <div class="wb-diff-toolbar-actions">
            {onToggleFullContext && !diff.fullContextUnavailable && (!singleSidedKind || fullContext || Boolean(diff.truncated)) ? (
              <div class="wb-diff-mode-toggle" role="group" aria-label={uiText("Diff 上下文范围")}>
                <button
                  type="button"
                  class="wb-diff-mode-btn"
                  aria-pressed={!fullContext}
                  onClick={() => {
                    if (fullContext) {
                      writeStoredDiffFullContext(false);
                      onToggleFullContext(false);
                    }
                  }}
                >{uiText("分块")}</button>
                <button
                  type="button"
                  class="wb-diff-mode-btn"
                  aria-pressed={fullContext}
                  onClick={() => {
                    if (!fullContext) {
                      writeStoredDiffFullContext(true);
                      onToggleFullContext(true);
                    }
                  }}
                >{uiText("完整文件")}</button>
              </div>
            ) : null}
            {!narrowPane && !singleSidedKind ? (
              <div class="wb-diff-mode-toggle" role="group" aria-label={uiText("Diff 视图模式")}>
                {(["unified", "split"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    class="wb-diff-mode-btn"
                    aria-pressed={viewMode === mode}
                    onClick={() => {
                      setViewMode(mode);
                      writeStoredDiffViewMode(mode);
                    }}
                  >{mode === "unified" ? uiText("单栏") : uiText("双栏对比")}</button>
                ))}
              </div>
            ) : null}
            {effectiveMode === "unified" ? (
              <button type="button" class="wb-diff-control" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
                {uiText("自动换行")}
              </button>
            ) : null}
            {changeCount > 1 ? (
              <div class="wb-diff-toolbar-actions">
                <Select
                  id={`${viewerId}-jump`}
                  label={uiText("跳转到变更块")}
                  value={jumpTarget}
                  options={[
                    { value: "", label: uiText("跳转到变更块") },
                    ...Array.from({ length: changeCount }, (_, idx) => ({
                      value: String(idx + 1),
                      label: uiText("第 {0} 块", idx + 1)
                    }))
                  ]}
                  onChange={(val) => {
                    setJumpTarget(val);
                    if (val) jumpToChange(Number(val));
                  }}
                  className="studio-select-sm"
                  align="end"
                />
              </div>
            ) : null}
            <ActionMenu label={uiText("差异操作")} triggerClass="btn-ghost btn-icon-xs"
              entries={() => [{ label: uiText("查看原始补丁"), onSelect: openPatch }]} />
          </div>
        </div>
      ) : null}

      {previewNote ? <div class="wb-truncation-note" role="status">{previewNote}</div> : null}
      {unanchoredFindings.length > 0 ? (
        <div class="wb-ai-finding-file-banner">
          {unanchoredFindings.map(renderAiFindingCard)}
        </div>
      ) : null}
      {diff.truncated ? (
        <div class="wb-truncation-note">
          {fullContext ? uiText("完整文件差异较长，仅预览前 1 MB。") : uiText("差异文本较长，仅预览前 256 KB。")}
        </div>
      ) : null}

      {diff.isBinary ? (
        <div class="wb-empty-note" style={{ padding: "20px" }}>{uiText("二进制文件变更，不支持文本 Diff。")}</div>
      ) : blocks.length === 0 ? (
        previewNote ? null : (
          <div class="wb-empty-note" style={{ padding: "20px" }}>
            {emptyMessage || uiText("当前文件没有未提交的文本差异。")}
          </div>
        )
      ) : changeCount === 0 ? (
        <div class="wb-diff-patch-fallback">
          <span>{uiText("没有可显示的逐行差异。")}</span>
          <button type="button" class="wb-diff-control" onClick={event => {
            event.currentTarget.focus({ preventScroll: true });
            openPatch();
          }}>{uiText("查看原始补丁")}</button>
        </div>
      ) : blocks.map((block, blockIdx) => block.changes.length > 0 ? (
        <div key={`${block.layer}:${block.fingerprint || ""}`} class="wb-diff-layer-block">
          {showLayerHeaders ? (
            <div class="wb-diff-layer-header">
              <span>{layerDisplayLabel(block.layer)}</span>
              {block.truncated ? <span>{uiText("已截断")}</span> : null}
            </div>
          ) : null}
          {block.changes.map((change, idx) => {
            const number = ++changeNumber;
            const key = `${blockIdx}:${idx}`;
            const blockId = headingId(number);
            return (
              <section key={key} class="wb-diff-change">
                <div class="wb-diff-change-header">
                  <h3 id={blockId} tabIndex={-1} class="wb-diff-change-title">
                    <span>
                      {singleSidedKind === "added"
                        ? uiText("新增文件")
                        : singleSidedKind === "deleted"
                          ? uiText("删除文件")
                          : fullContext && block.changes.length === 1
                            ? uiText("完整文件")
                            : uiText("第 {0} 块", number)}
                    </span>
                    <span class="wb-diff-range">{uiText("旧版 {0} → 新版 {1}", displayLineRange(change, "old"), displayLineRange(change, "new"))}</span>
                  </h3>
                  {renderHunkButton(block, change)}
                </div>
                {effectiveMode === "split" ? renderSplit(change, block) : (
                  <div class={`wb-diff-viewer ${wrap ? "is-wrap" : "is-nowrap"}`}
                    tabIndex={wrap ? undefined : 0} role={wrap ? undefined : "region"} aria-labelledby={wrap ? undefined : blockId}>
                    <div class="wb-diff-code-rows">
                      {block.layer === "git-unstaged" && !fullContext ? renderGap(block.changes[idx - 1], change, key) : null}
                      {buildCollapsibleUnifiedEntries(change.lines, key, expandedCtx, oldLine, fullContext).map((item) => item.kind === "collapsed" ? (
                        <div key={item.key} class="wb-diff-context-expander">
                          <button type="button" class="wb-diff-expand-btn" onClick={() => setExpandedCtx((prev) => new Set([...prev, item.key]))}>
                            {uiText("展开中间 {0} 行未变更上下文", item.count)}
                          </button>
                        </div>
                      ) : renderUnifiedLine(item.row, item.idx, block, unifiedSegments[blockIdx]?.[idx]?.get(item.idx)))}
                    </div>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ) : null)}

      {!diff.isBinary && blocks.length > 0 ? (
        <dialog ref={patchDialog} class="wb-diff-patch-dialog" aria-labelledby={`${viewerId}-patch-title`}
          onClose={() => setPatchOpen(false)}
          onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}>
          <header class="wb-diff-patch-header">
            <h2 id={`${viewerId}-patch-title`}>{uiText("原始补丁")}</h2>
            <button type="button" class="wb-diff-control" autofocus onClick={() => patchDialog.current?.close()}>{uiText("关闭")}</button>
          </header>
          {patchOpen ? <div class="wb-diff-patch-body">
            {blocks.map(block => (
              <section key={block.layer} class="wb-diff-patch-layer">
                {showLayerHeaders ? <h3>{layerDisplayLabel(block.layer)}</h3> : null}
                {block.truncated || diff.truncated ? <p>{uiText("已截断")}</p> : null}
                <pre tabIndex={0} aria-label={showLayerHeaders ? layerDisplayLabel(block.layer) : uiText("原始补丁")}>{block.diff}</pre>
              </section>
            ))}
          </div> : null}
        </dialog>
      ) : null}

      {onAdd ? (
        <DiffComments
          key={`${review.sessionKey}::${source}::${path}`}
          state={review}
          verify={verify}
          onAdd={onAdd}
          isStale={(noteItem) => {
            if (noteItem.source !== source || noteItem.path !== path) return false;
            const targetBlock = noteItem.layer ? blocks.find((b) => b.layer === noteItem.layer) : undefined;
            if (noteItem.layer && !targetBlock) return true;
            if (noteItem.fingerprint && targetBlock?.fingerprint && noteItem.fingerprint !== targetBlock.fingerprint) return true;
            const rowsToCheck = targetBlock?.lines ?? blocks.flatMap((b) => b.lines);
            return !rowsToCheck.some(
              (row) => (noteItem.side === "old" ? row.oldNo : row.newNo) === noteItem.line && row.text === noteItem.code
            );
          }}
        />
      ) : null}
    </div>
  );
});
