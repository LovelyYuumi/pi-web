import { decodeHTMLStrict } from "entities/lib/decode.js";
import type { Token, Tokens } from "marked";

export interface TableColumnMetric {
  kind: "compact" | "medium" | "wide";
  minPx: number;
  idealPx: number;
  widthPercent: number;
  compactHeader: boolean;
}

export interface TableLayoutMetrics {
  colCount: number;
  rowCount: number;
  columns: TableColumnMetric[];
  minTableWidthPx: number;
  modalMinTableWidthPx: number;
}

const CJK_OR_FULLWIDTH_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE10-\uFE6F\uFF00-\uFFEF\u3000-\u303F]/;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Decides whether an inline `<code>` span inside a table cell should be allowed to wrap.
 * Short atomic tokens (field names, status codes, flags) stay `nowrap` so they never fracture,
 * while multi-word snippets (SQL, shell commands) and long paths/identifiers wrap cleanly.
 */
export function shouldWrapTableInlineCode(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  if (/\s/.test(text)) return true;
  if (text.length > 26) return true;
  if (text.length > 18 && /[\/\\.,;:?&=()[\]{}]/.test(text)) return true;
  return false;
}

/** Extracts plain display text from marked inline tokens without mutating AST nodes. */
export function extractTableCellText(tokens: Token[] | undefined): string {
  if (!tokens || tokens.length === 0) return "";
  let out = "";
  for (const tok of tokens) {
    switch (tok.type) {
      case "text": {
        const t = tok as Tokens.Text;
        out += t.tokens ? extractTableCellText(t.tokens) : decodeHTMLStrict(t.text);
        break;
      }
      case "escape":
        out += (tok as Tokens.Escape).text;
        break;
      case "codespan":
        out += (tok as Tokens.Codespan).text;
        break;
      case "strong":
      case "em":
      case "del":
        out += extractTableCellText((tok as Tokens.Strong).tokens);
        break;
      case "link": {
        const link = tok as Tokens.Link;
        out += link.tokens?.length ? extractTableCellText(link.tokens) : decodeHTMLStrict(link.text);
        break;
      }
      case "image":
        out += decodeHTMLStrict((tok as Tokens.Image).text || "");
        break;
      case "br":
        out += " ";
        break;
      case "html":
        out += /^<br[ \t]*\/?>$/i.test(tok.raw) ? " " : tok.raw;
        break;
      default:
        if ("raw" in tok && typeof tok.raw === "string") out += tok.raw;
        break;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Measures approximate character units where CJK/fullwidth glyphs count wider than ASCII. */
export function measureVisualLength(text: string): number {
  const normalized = text.replace(/\s+/g, " ").trim();
  let width = 0;
  for (const ch of normalized) {
    width += CJK_OR_FULLWIDTH_RE.test(ch) ? 1.75 : 1;
  }
  return width;
}

function inspectCellCodes(tokens: Token[] | undefined): {
  hasWrappableCode: boolean;
  maxCompactCodeVisual: number;
} {
  let hasWrappableCode = false;
  let maxCompactCodeVisual = 0;
  const walk = (list: Token[] | undefined): void => {
    if (!list) return;
    for (const tok of list) {
      if (tok.type === "codespan") {
        const code = (tok as Tokens.Codespan).text;
        if (shouldWrapTableInlineCode(code)) {
          hasWrappableCode = true;
        } else {
          maxCompactCodeVisual = Math.max(maxCompactCodeVisual, measureVisualLength(code));
        }
      } else if ("tokens" in tok && Array.isArray(tok.tokens)) {
        walk(tok.tokens);
      }
    }
  };
  walk(tokens);
  return { hasWrappableCode, maxCompactCodeVisual };
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * ratio)));
  return sorted[idx] ?? 0;
}

/**
 * Computes balanced column width budgets from a parsed GFM table AST so:
 * - compact index/badge columns stay trim,
 * - prose & long SQL columns get comfortable readable minimums without starving neighbors,
 * - dense 5+ column tables keep readable minimums and scroll/expand instead of crushing cells.
 */
export function analyzeTableColumns(table: Tokens.Table): TableLayoutMetrics {
  const colCount = table.header.length;
  const rowCount = table.rows.length;
  if (colCount === 0) {
    return { colCount: 0, rowCount, columns: [], minTableWidthPx: 0, modalMinTableWidthPx: 0 };
  }
  if (colCount === 1) {
    const headerText = extractTableCellText(table.header[0]?.tokens);
    return {
      colCount: 1,
      rowCount,
      columns: [{
        kind: "wide",
        minPx: 180,
        idealPx: 480,
        widthPercent: 100,
        compactHeader: measureVisualLength(headerText) <= 14
      }],
      minTableWidthPx: 0,
      modalMinTableWidthPx: 0
    };
  }

  const rawCols: Array<Omit<TableColumnMetric, "widthPercent">> = [];
  for (let ci = 0; ci < colCount; ci++) {
    const headerCell = table.header[ci];
    const headerText = extractTableCellText(headerCell?.tokens);
    const headerVisual = measureVisualLength(headerText);
    const headerCode = inspectCellCodes(headerCell?.tokens);

    const cellVisuals: number[] = [];
    let hasWrappableCode = headerCode.hasWrappableCode;
    let maxCompactCodeVisual = headerCode.maxCompactCodeVisual;

    for (let ri = 0; ri < rowCount; ri++) {
      const cell = table.rows[ri]?.[ci];
      if (!cell) continue;
      const text = extractTableCellText(cell.tokens);
      cellVisuals.push(measureVisualLength(text));
      const codeStats = inspectCellCodes(cell.tokens);
      if (codeStats.hasWrappableCode) hasWrappableCode = true;
      if (codeStats.maxCompactCodeVisual > maxCompactCodeVisual) {
        maxCompactCodeVisual = codeStats.maxCompactCodeVisual;
      }
    }

    cellVisuals.sort((a, b) => a - b);
    const maxCellVisual = cellVisuals.length > 0 ? cellVisuals[cellVisuals.length - 1]! : 0;
    const p75Visual = percentile(cellVisuals, 0.75);
    const cappedMax = Math.min(130, maxCellVisual);
    const shortCodeFloor = maxCompactCodeVisual > 0 ? Math.round(maxCompactCodeVisual * 7.8 + 30) : 0;
    const headerFloor = Math.round(Math.min(headerVisual, 14) * 8.6 + 28);

    let kind: TableColumnMetric["kind"];
    let minPx: number;
    let idealPx: number;

    if (maxCellVisual <= 12 && headerVisual <= 12 && !hasWrappableCode) {
      kind = "compact";
      minPx = clamp(Math.max(headerFloor, shortCodeFloor, Math.round(maxCellVisual * 8.8 + 28)), 56, 128);
      idealPx = clamp(Math.round(minPx * 1.15), 64, 144);
    } else if (maxCellVisual <= 28 && !hasWrappableCode) {
      kind = "medium";
      minPx = clamp(Math.max(headerFloor, shortCodeFloor, Math.round(p75Visual * 7.6 + 32)), 104, 196);
      idealPx = clamp(Math.round(Math.max(minPx * 1.18, cappedMax * 7.8 + 36)), 128, 240);
    } else {
      kind = "wide";
      const baseMin = hasWrappableCode ? 204 : 168;
      minPx = clamp(Math.max(baseMin, headerFloor, Math.min(shortCodeFloor, 210)), 156, 236);
      const proseSignal = Math.max(p75Visual, cappedMax * 0.76, headerVisual);
      const scaled = Math.round(135 + Math.pow(proseSignal, 0.76) * 6.8 + (hasWrappableCode ? 34 : 0));
      idealPx = clamp(Math.max(minPx + 24, scaled), 192, 340);
    }

    rawCols.push({
      kind,
      minPx,
      idealPx,
      compactHeader: headerVisual <= 13 && !headerCode.hasWrappableCode
    });
  }

  const totalIdeal = rawCols.reduce((sum, col) => sum + col.idealPx, 0) || 1;
  let assigned = 0;
  const columns: TableColumnMetric[] = rawCols.map((col, idx) => {
    const widthPercent = idx === colCount - 1
      ? Number(Math.max(4, 100 - assigned).toFixed(2))
      : Number(((col.idealPx / totalIdeal) * 100).toFixed(2));
    assigned += widthPercent;
    return { ...col, widthPercent };
  });

  const rawMinSum = columns.reduce((sum, col) => sum + col.minPx, 0);
  // Keep compact 2-4 column tables snugly inside default prose width when naturally small,
  // while letting wide 5+ column tables preserve readable column minimums via horizontal scroll.
  const minTableWidthPx = colCount <= 2 ? Math.min(rawMinSum, 520) : Math.round(rawMinSum);
  const modalMinTableWidthPx = Math.round(columns.reduce((sum, col) => sum + Math.round(col.idealPx * 0.96), 0));

  return {
    colCount,
    rowCount,
    columns,
    minTableWidthPx,
    modalMinTableWidthPx
  };
}

function escapeMarkdownTableCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

/** Serializes a parsed GFM table back to clean Markdown (preferring raw source when intact). */
export function serializeTableToMarkdown(table: Tokens.Table): string {
  if (typeof table.raw === "string" && table.raw.trim().includes("|")) {
    return table.raw.trim();
  }
  const aligns = Array.isArray(table.align) ? table.align : [];
  const headerLine = `| ${table.header.map((c) => escapeMarkdownTableCell(extractTableCellText(c.tokens))).join(" | ")} |`;
  const sepLine = `| ${table.header.map((_, ci) => {
    const align = aligns[ci];
    if (align === "center") return ":---:";
    if (align === "right") return "---:";
    if (align === "left") return ":---";
    return "---";
  }).join(" | ")} |`;
  const bodyLines = table.rows.map((row) =>
    `| ${table.header.map((_, ci) => escapeMarkdownTableCell(extractTableCellText(row[ci]?.tokens))).join(" | ")} |`
  );
  return [headerLine, sepLine, ...bodyLines].join("\n");
}

function sanitizeTsvCell(text: string): string {
  return text.replace(/[\t\r\n]+/g, " ").trim();
}

/** Serializes a parsed GFM table to tab-separated values for direct paste into Excel / Sheets / WPS. */
export function serializeTableToTsv(table: Tokens.Table): string {
  const header = table.header.map((c) => sanitizeTsvCell(extractTableCellText(c.tokens))).join("\t");
  const rows = table.rows.map((row) =>
    table.header.map((_, ci) => sanitizeTsvCell(extractTableCellText(row[ci]?.tokens))).join("\t")
  );
  return [header, ...rows].join("\n");
}
