import type { DiffLayerKind, DiffLayerPayload } from "@shared/types";
import type { ComponentChildren } from "preact";
import { memo } from "preact/compat";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { serverText, uiText, useLanguage } from "../../lib/i18n";
import { DiffComments, layerDisplayLabel, type DiffCommentsState, type ReviewComment } from "../DiffComments";
import { computeIntralineDiff, type InlineDiffSegment } from "./diff-intraline";
import { buildSplitRows, parseDiffLines, splitDiffPrefix, type ParsedDiffLine } from "./diff-parse";
import {
  canSyntaxHighlightDiff,
  languageFromFilePath,
  renderHighlightedDiffCode,
  useDiffHighlighter
} from "./diff-syntax";
import "../../styles/diff.css";

const DIFF_VIEW_STORAGE_KEY = "pi-web-diff-view-mode";
const CONTEXT_COLLAPSE_THRESHOLD = 8;
const CONTEXT_VISIBLE_EDGE = 3;
const MAX_INTRALINE_PAIR_BLOCK = 24;

export type DiffViewMode = "unified" | "split";

function readStoredDiffViewMode(): DiffViewMode {
  try {
    return localStorage.getItem(DIFF_VIEW_STORAGE_KEY) === "split" ? "split" : "unified";
  } catch {
    return "unified";
  }
}

function writeStoredDiffViewMode(mode: DiffViewMode): void {
  try {
    localStorage.setItem(DIFF_VIEW_STORAGE_KEY, mode);
  } catch {
    // Storage optional.
  }
}

function renderSegments(segments: InlineDiffSegment[], cls: string): ComponentChildren {
  return segments.map((seg, idx) =>
    seg.changed ? (
      <mark key={idx} class={cls}>
        {seg.text}
      </mark>
    ) : (
      seg.text
    )
  );
}

interface DiffInputLike {
  diff: string;
  fingerprint?: string;
  layers?: DiffLayerPayload[];
  isBinary: boolean;
  tooLarge?: boolean;
  truncated?: boolean;
}

interface ResolvedLayerBlock {
  layer: DiffLayerKind;
  fingerprint?: string;
  diffVersion?: string;
  hunkIds?: string[];
  truncated?: boolean;
  lines: ParsedDiffLine[];
}

function resolveLayerBlocks(
  diff: DiffInputLike,
  source: string
): ResolvedLayerBlock[] {
  if (Array.isArray(diff.layers) && diff.layers.length > 0) {
    return diff.layers
      .map((item) => ({
        layer: item.layer,
        fingerprint: item.fingerprint,
        diffVersion: item.diffVersion,
        hunkIds: item.hunkIds,
        truncated: item.truncated,
        lines: item.diff.trim() ? parseDiffLines(item.diff) : []
      }))
      .filter((item) => item.lines.length > 0);
  }
  const fallbackLayer: DiffLayerKind = source === "session" ? "session" : source === "git" ? "git-unstaged" : "turn";
  const lines = diff.diff.trim() ? parseDiffLines(diff.diff) : [];
  return lines.length > 0
    ? [{ layer: fallbackLayer, fingerprint: diff.fingerprint, truncated: diff.truncated, lines }]
    : [];
}

function computeUnifiedSegments(lines: readonly ParsedDiffLine[]) {
  const intralineByIdx = new Map<number, { cls: string; segments: InlineDiffSegment[] }>();
  let i = 0;
  while (i < lines.length) {
    const dels: number[] = [];
    while (i < lines.length && lines[i]!.cls === "diff-del") {
      dels.push(i++);
    }
    const adds: number[] = [];
    while (i < lines.length && lines[i]!.cls === "diff-add") {
      adds.push(i++);
    }
    const pairCount = Math.min(dels.length, adds.length);
    if (pairCount > 0 && pairCount <= MAX_INTRALINE_PAIR_BLOCK) {
      for (let k = 0; k < pairCount; k++) {
        const dIdx = dels[k]!;
        const aIdx = adds[k]!;
        const oldCode = splitDiffPrefix(lines[dIdx]!).code;
        const newCode = splitDiffPrefix(lines[aIdx]!).code;
        const intra = computeIntralineDiff(oldCode, newCode);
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
  | { kind: "collapsed"; key: string; rows: Array<{ row: ParsedDiffLine; idx: number }> };

function buildCollapsibleUnifiedEntries(
  lines: readonly ParsedDiffLine[],
  expandedKeys: ReadonlySet<string>,
  oldLine?: number
): UnifiedRenderEntry[] {
  const entries: UnifiedRenderEntry[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.cls !== "diff-ctx") {
      entries.push({ kind: "line", row: lines[i]!, idx: i });
      i++;
      continue;
    }
    const start = i;
    while (i < lines.length && lines[i]!.cls === "diff-ctx") i++;
    const runLen = i - start;
    const collapseKey = `ctx-${start}-${i}`;
    const containsRef =
      Boolean(oldLine) &&
      lines.slice(start, i).some((r) => r.oldNo === String(oldLine));
    if (runLen > CONTEXT_COLLAPSE_THRESHOLD && !expandedKeys.has(collapseKey) && !containsRef) {
      for (let k = start; k < start + CONTEXT_VISIBLE_EDGE; k++) {
        entries.push({ kind: "line", row: lines[k]!, idx: k });
      }
      const hiddenRows: Array<{ row: ParsedDiffLine; idx: number }> = [];
      for (let k = start + CONTEXT_VISIBLE_EDGE; k < i - CONTEXT_VISIBLE_EDGE; k++) {
        hiddenRows.push({ row: lines[k]!, idx: k });
      }
      entries.push({ kind: "collapsed", key: collapseKey, rows: hiddenRows });
      for (let k = i - CONTEXT_VISIBLE_EDGE; k < i; k++) {
        entries.push({ kind: "line", row: lines[k]!, idx: k });
      }
    } else {
      for (let k = start; k < i; k++) {
        entries.push({ kind: "line", row: lines[k]!, idx: k });
      }
    }
  }
  return entries;
}

export const DiffViewer = memo(function DiffViewer({
  diff,
  path,
  source,
  review,
  verify,
  onAdd,
  oldLine,
  note,
  emptyMessage,
  onLoadContextSlice,
  onHunkAction,
  hunkBusy
}: {
  diff: DiffInputLike;
  path: string;
  source: string;
  oldLine?: number;
  review: DiffCommentsState;
  verify: (notes: ReviewComment[]) => Promise<Map<string, "changed" | "unavailable">>;
  onAdd?: (message: string) => void;
  note?: string;
  emptyMessage?: string;
  onLoadContextSlice?: (startLine: number, endLine: number) => Promise<string[] | null>;
  onHunkAction?: (layer: "git-staged" | "git-unstaged", diffVersion: string, hunkId: string) => Promise<void>;
  hunkBusy?: boolean;
}) {
  useLanguage();
  const previewNote = note || (diff.tooLarge
    ? serverText("文件体积或变更规模超过单文件 Diff 上限（512 KB / 10,000 行），已跳过文本预览。")
    : undefined);
  const scrollRef = useRef<HTMLDivElement>(null);
  const referenceRow = useRef<HTMLDivElement>(null);
  const [viewMode, setViewMode] = useState<DiffViewMode>(readStoredDiffViewMode);
  const [narrowPane, setNarrowPane] = useState(false);
  const [expandedCtx, setExpandedCtx] = useState<Set<string>>(() => new Set());
  const [fetchedSlices, setFetchedSlices] = useState<Record<string, string[]>>({});
  const [loadingSliceKey, setLoadingSliceKey] = useState<string>("");

  useEffect(() => {
    setExpandedCtx(new Set());
    setFetchedSlices({});
    setLoadingSliceKey("");
  }, [diff, path, source]);

  useEffect(() => {
    referenceRow.current?.scrollIntoView({ block: "center" });
  }, [diff, oldLine]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      setNarrowPane(el.clientWidth > 0 && el.clientWidth < 768);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const blocks = useMemo(() => resolveLayerBlocks(diff, source), [diff, source]);
  const totalLines = useMemo(() => blocks.reduce((acc, b) => acc + b.lines.length, 0), [blocks]);
  const diffBytes = diff.diff.length;
  const language = useMemo(() => languageFromFilePath(path), [path]);
  const syntaxEligible = canSyntaxHighlightDiff(totalLines, diffBytes, diff.truncated);
  const lowlightReady = useDiffHighlighter(language, syntaxEligible);
  const effectiveMode: DiffViewMode = narrowPane ? "unified" : viewMode;
  const unifiedIntralineByBlock = useMemo(() => {
    if (effectiveMode !== "unified") return [];
    return blocks.map((b) => computeUnifiedSegments(b.lines));
  }, [blocks, effectiveMode]);

  const lineNumberButton = (
    row: ParsedDiffLine,
    side: "old" | "new",
    layer: DiffLayerKind,
    fingerprint?: string
  ) => {
    const n = side === "old" ? row.oldNo : row.newNo;
    const cls = "wb-line-no " + (side === "old" ? "wb-diff-old-no" : "wb-diff-new-no");
    if (!onAdd || !/^\d+$/.test(n)) return <span class={cls}>{n}</span>;
    return (
      <button
        type="button"
        class={cls + " wb-comment-line"}
        aria-label={uiText(side === "old" ? "批注旧版第 {0} 行" : "批注新版第 {0} 行", n)}
        data-tooltip={uiText("添加行批注")}
        onClick={() => {
          const id = review.select({
            path,
            source,
            layer,
            ...(fingerprint ? { fingerprint } : {}),
            side,
            line: n,
            code: row.text
          });
          requestAnimationFrame(() => document.getElementById("review-" + id)?.focus());
        }}
      >
        {n}
      </button>
    );
  };

  const renderCodeCell = (
    row: ParsedDiffLine,
    override?: { cls: string; segments: InlineDiffSegment[] }
  ) => {
    const { prefix, code } = splitDiffPrefix(row);
    const body = override
      ? renderSegments(override.segments, override.cls)
      : row.cls === "diff-hunk" || row.cls === "diff-meta"
        ? code
        : renderHighlightedDiffCode(code, language, syntaxEligible, lowlightReady);
    return (
      <>
        {prefix ? <span class="wb-diff-prefix">{prefix}</span> : null}
        {body}
      </>
    );
  };

  const showLayerHeaders = blocks.length > 1 || (source === "git" && blocks.length === 1);

  return (
    <div ref={scrollRef} class="wb-preview-scroll wb-review-scroll">
      {blocks.length > 0 ? (
        <div class="wb-diff-toolbar">
          <div class="wb-diff-toolbar-meta">
            <span>{uiText("{0} 行差异", totalLines)}</span>
            {!syntaxEligible ? <span>· {uiText("大差异已降级纯文本")}</span> : null}
            {narrowPane && viewMode === "split" ? <span>· {uiText("窄视口已切换单栏")}</span> : null}
          </div>
          {!narrowPane ? (
            <div class="wb-diff-mode-toggle" role="group" aria-label={uiText("Diff 视图模式")}>
              <button
                type="button"
                class={`wb-diff-mode-btn${viewMode === "unified" ? " is-active" : ""}`}
                onClick={() => {
                  setViewMode("unified");
                  writeStoredDiffViewMode("unified");
                }}
              >
                {uiText("单栏")}
              </button>
              <button
                type="button"
                class={`wb-diff-mode-btn${viewMode === "split" ? " is-active" : ""}`}
                onClick={() => {
                  setViewMode("split");
                  writeStoredDiffViewMode("split");
                }}
              >
                {uiText("双栏对比")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {previewNote ? <div class="wb-truncation-note" role="status">{previewNote}</div> : null}
      {diff.truncated ? (
        <div class="wb-truncation-note">{uiText("差异文本较长，仅预览前 256 KB。")}</div>
      ) : null}

      {diff.isBinary ? (
        <div class="wb-empty-note" style={{ padding: "20px" }}>{uiText("二进制文件变更，不支持文本 Diff。")}</div>
      ) : blocks.length === 0 ? (
        previewNote ? null : (
          <div class="wb-empty-note" style={{ padding: "20px" }}>
            {emptyMessage || uiText("当前文件没有未提交的文本差异。")}
          </div>
        )
      ) : (
        blocks.map((block, blockIdx) => {
          const intraline = unifiedIntralineByBlock[blockIdx] ?? new Map();
          const layerLabel = layerDisplayLabel(block.layer);
          const expandAllInLayer = (key: string) => {
            setExpandedCtx((prev) => {
              const next = new Set(prev);
              next.add(`${block.layer}:${key}`);
              return next;
            });
          };
          const handleFetchGap = async (gapKey: string, startLine: number, endLine: number) => {
            if (!onLoadContextSlice || loadingSliceKey) return;
            setLoadingSliceKey(gapKey);
            try {
              const slice = await onLoadContextSlice(startLine, endLine);
              if (slice && slice.length > 0) {
                setFetchedSlices((prev) => ({ ...prev, [gapKey]: slice }));
              }
            } finally {
              setLoadingSliceKey("");
            }
          };

          const canActOnHunks =
            Boolean(onHunkAction) &&
            (block.layer === "git-staged" || block.layer === "git-unstaged") &&
            Boolean(block.diffVersion) &&
            Array.isArray(block.hunkIds) &&
            block.hunkIds.length > 0;
          const hunkIdByRowIdx = new Map<number, string>();
          if (canActOnHunks && block.hunkIds) {
            let hPos = 0;
            for (let li = 0; li < block.lines.length; li++) {
              const ln = block.lines[li]!;
              if (ln.cls === "diff-hunk" && /^@@\s+-\d+/.test(ln.text)) {
                const hid = block.hunkIds[hPos++];
                if (hid) hunkIdByRowIdx.set(li, hid);
              }
            }
          }
          const renderHunkButton = (hunkId: string | undefined) => {
            if (!hunkId || !canActOnHunks || !block.diffVersion) return null;
            const isStaged = block.layer === "git-staged";
            return (
              <button
                type="button"
                class={`wb-hunk-action-btn${isStaged ? " is-unstage" : ""}`}
                disabled={hunkBusy}
                onClick={() => void onHunkAction?.(block.layer as "git-staged" | "git-unstaged", block.diffVersion!, hunkId)}
                data-tooltip={isStaged ? uiText("仅取消暂存此 Hunk") : uiText("仅暂存此 Hunk")}
              >
                {isStaged ? uiText("− 取消暂存块") : uiText("+ 暂存此块")}
              </button>
            );
          };

          let splitHunkCounter = 0;
          return (
            <div key={`${block.layer}:${block.fingerprint || ""}`} class="wb-diff-layer-block">
              {showLayerHeaders && layerLabel ? (
                <div class="wb-diff-layer-header">
                  <span>{layerLabel}</span>
                  {block.truncated ? <span>{uiText("已截断")}</span> : null}
                </div>
              ) : null}

              {effectiveMode === "split" ? (
                <div class="wb-diff-split-viewer">
                  {buildSplitRows(block.lines).map((entry, idx) => {
                    if (entry.kind === "banner") {
                      const hid =
                        entry.row.cls === "diff-hunk" && /^@@\s+-\d+/.test(entry.row.text)
                          ? block.hunkIds?.[splitHunkCounter++]
                          : undefined;
                      return (
                        <div key={idx} class="wb-diff-split-banner">
                          <span class="wb-diff-hunk-text">{entry.row.text}</span>
                          {renderHunkButton(hid)}
                        </div>
                      );
                    }
                    if (entry.kind === "context") {
                      const isRef = Boolean(oldLine && entry.row.oldNo === String(oldLine));
                      return (
                        <div
                          key={idx}
                          ref={isRef ? referenceRow : undefined}
                          class={`wb-diff-split-row${isRef ? " is-reference-line" : ""}`}
                        >
                          <div class="wb-diff-split-cell diff-ctx">
                            {lineNumberButton(entry.row, "old", block.layer, block.fingerprint)}
                            <span class="wb-diff-split-code">{renderCodeCell(entry.row)}</span>
                          </div>
                          <div class="wb-diff-split-cell diff-ctx">
                            {lineNumberButton(entry.row, "new", block.layer, block.fingerprint)}
                            <span class="wb-diff-split-code">{renderCodeCell(entry.row)}</span>
                          </div>
                        </div>
                      );
                    }
                    const intra =
                      entry.left && entry.right
                        ? computeIntralineDiff(splitDiffPrefix(entry.left).code, splitDiffPrefix(entry.right).code)
                        : null;
                    const leftRef = Boolean(oldLine && entry.left?.oldNo === String(oldLine));
                    return (
                      <div key={idx} ref={leftRef ? referenceRow : undefined} class={`wb-diff-split-row${leftRef ? " is-reference-line" : ""}`}>
                        <div class={`wb-diff-split-cell ${entry.left ? "diff-del" : "is-empty"}`}>
                          {entry.left
                            ? lineNumberButton(entry.left, "old", block.layer, block.fingerprint)
                            : <span class="wb-line-no" />}
                          <span class="wb-diff-split-code">
                            {entry.left
                              ? renderCodeCell(entry.left, intra ? { cls: "wb-diff-inline-del", segments: intra.oldSegments } : undefined)
                              : "\u00A0"}
                          </span>
                        </div>
                        <div class={`wb-diff-split-cell ${entry.right ? "diff-add" : "is-empty"}`}>
                          {entry.right
                            ? lineNumberButton(entry.right, "new", block.layer, block.fingerprint)
                            : <span class="wb-line-no" />}
                          <span class="wb-diff-split-code">
                            {entry.right
                              ? renderCodeCell(entry.right, intra ? { cls: "wb-diff-inline-add", segments: intra.newSegments } : undefined)
                              : "\u00A0"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div class="wb-diff-viewer">
                  {buildCollapsibleUnifiedEntries(
                    block.lines,
                    new Set(
                      Array.from(expandedCtx)
                        .filter((k) => k.startsWith(`${block.layer}:`))
                        .map((k) => k.slice(`${block.layer}:`.length))
                    ),
                    oldLine
                  ).map((item) => {
                    if (item.kind === "collapsed") {
                      return (
                        <div key={item.key} class="wb-diff-context-expander">
                          <button
                            type="button"
                            class="wb-diff-expand-btn"
                            onClick={() => expandAllInLayer(item.key)}
                          >
                            {uiText("展开中间 {0} 行未变更上下文", item.rows.length)}
                          </button>
                        </div>
                      );
                    }
                    const { row, idx } = item;
                    const isRef = Boolean(oldLine && row.oldNo === String(oldLine));
                    let gapControl: ComponentChildren = null;
                    if (onLoadContextSlice && row.cls === "diff-hunk" && idx > 0) {
                      const prevRow = block.lines[idx - 1];
                      const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(row.text);
                      const prevNew = prevRow && /^\d+$/.test(prevRow.newNo) ? Number(prevRow.newNo) : 0;
                      const nextNew = hunkMatch ? Number(hunkMatch[2]) : 0;
                      if (prevNew > 0 && nextNew > prevNew + 1) {
                        const gapStart = prevNew + 1;
                        const gapEnd = Math.min(nextNew - 1, gapStart + 19);
                        const gapKey = `${block.layer}:${idx}`;
                        const loaded = fetchedSlices[gapKey];
                        if (loaded) {
                          gapControl = loaded.map((text, sliceOffset) => {
                            const ln = String(gapStart + sliceOffset);
                            const synthRow: ParsedDiffLine = { cls: "diff-ctx", oldNo: "", newNo: ln, text: ` ${text}` };
                            return (
                              <div key={`${gapKey}-${sliceOffset}`} class="wb-diff-line diff-ctx">
                                <span class="wb-line-no wb-diff-old-no" />
                                <span class="wb-line-no wb-diff-new-no">{ln}</span>
                                <span class="wb-line-code">{renderCodeCell(synthRow)}</span>
                              </div>
                            );
                          });
                        } else {
                          gapControl = (
                            <div class="wb-diff-context-expander">
                              <button
                                type="button"
                                class="wb-diff-expand-btn"
                                disabled={loadingSliceKey === gapKey}
                                onClick={() => void handleFetchGap(gapKey, gapStart, gapEnd)}
                              >
                                {loadingSliceKey === gapKey
                                  ? uiText("加载上下文…")
                                  : uiText("展开前 {0} 行源文件上下文", gapEnd - gapStart + 1)}
                              </button>
                            </div>
                          );
                        }
                      }
                    }
                    const hunkId = hunkIdByRowIdx.get(idx);
                    return (
                      <div key={idx}>
                        {gapControl}
                        <div
                          ref={isRef ? referenceRow : undefined}
                          class={`wb-diff-line ${row.cls}${isRef ? " is-reference-line" : ""}`}
                        >
                          {lineNumberButton(row, "old", block.layer, block.fingerprint)}
                          {lineNumberButton(row, "new", block.layer, block.fingerprint)}
                          <span class="wb-line-code">{renderCodeCell(row, intraline.get(idx))}</span>
                          {renderHunkButton(hunkId)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })
      )}

      {onAdd ? (
        <DiffComments
          key={`${review.sessionKey}::${source}::${path}`}
          state={review}
          verify={verify}
          onAdd={onAdd}
          isStale={(noteItem) => {
            if (noteItem.source !== source || noteItem.path !== path) return false;
            const targetBlock = noteItem.layer
              ? blocks.find((b) => b.layer === noteItem.layer)
              : undefined;
            if (noteItem.layer && !targetBlock) return true;
            if (noteItem.fingerprint && targetBlock?.fingerprint && noteItem.fingerprint !== targetBlock.fingerprint) {
              return true;
            }
            const rowsToCheck = targetBlock
              ? targetBlock.lines
              : blocks.flatMap((b) => b.lines);
            return !rowsToCheck.some(
              (row) => (noteItem.side === "old" ? row.oldNo : row.newNo) === noteItem.line && row.text === noteItem.code
            );
          }}
        />
      ) : null}
    </div>
  );
});
