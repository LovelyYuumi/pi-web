import { describe, expect, it } from "vitest";
import type { VNode } from "preact";
import type { Tokens } from "marked";
import { lexMarkdown } from "../../web/src/lib/markdown-lexer.js";
import { SafeMarkdown } from "../../web/src/lib/markdown.js";
import {
  analyzeTableColumns,
  serializeTableToMarkdown,
  serializeTableToTsv,
  shouldWrapTableInlineCode
} from "../../web/src/lib/markdown-table.js";

function serializeVNode(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") {
    return String(node).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  if (Array.isArray(node)) return node.map(serializeVNode).join("");
  if (typeof node === "object") {
    const v = node as VNode<Record<string, unknown>>;
    if (typeof v.type === "function") {
      return serializeVNode((v.type as (p: unknown) => unknown)(v.props));
    }
    const tag = String(v.type);
    const props = v.props || {};
    const attrs = Object.entries(props)
      .filter(([k, val]) => k !== "children" && k !== "key" && val !== undefined && val !== false)
      .map(([k, val]) => `${k}="${String(val).replace(/"/g, "&quot;")}"`)
      .join(" ");
    const open = attrs ? `<${tag} ${attrs}>` : `<${tag}>`;
    return `${open}${serializeVNode(props.children)}</${tag}>`;
  }
  return "";
}

function firstTableToken(markdown: string): Tokens.Table {
  const tok = lexMarkdown(markdown).find((item) => item.type === "table");
  if (!tok || tok.type !== "table") throw new Error("Expected a table token");
  return tok as Tokens.Table;
}

describe("Markdown table layout heuristics & serialization", () => {
  it("keeps short atomic inline code compact while wrapping long SQL, commands, and file paths", () => {
    expect(shouldWrapTableInlineCode("bpms_id")).toBe(false);
    expect(shouldWrapTableInlineCode("deleted=0")).toBe(false);
    expect(shouldWrapTableInlineCode("P0")).toBe(false);
    expect(shouldWrapTableInlineCode("v1.12.0")).toBe(false);
    expect(shouldWrapTableInlineCode("SELECT id,bpms_id FROM bpms_draft WHERE biz_name=? AND deleted=0")).toBe(true);
    expect(shouldWrapTableInlineCode("git checkout -b fix/table")).toBe(true);
    expect(shouldWrapTableInlineCode("src/server/runtime-manager.ts:1059")).toBe(true);
    expect(shouldWrapTableInlineCode("very_long_identifier_without_any_delimiters_at_all")).toBe(true);
  });

  it("balances 4-column SQL risk tables so prose columns are never crushed and total width fits standard prose", () => {
    const md = [
      "| 表 | SQL / 位置 | 风险点 | 建议 |",
      "| :--- | :--- | :--- | :--- |",
      "| 1 | `SELECT id,bpms_id FROM bpms_draft WHERE biz_name=? AND biz_mode=? AND change_status IN (...)` | 大数据量时 `change_status` 选择性低，容易走全表扫描并导致高延迟 | 对 `(biz_name, biz_mode, change_status)` 建立联合索引并加分页 |",
      "| 2 | `UPDATE custom_api_event_action_version SET status=1 WHERE custom_api_id=:apiId AND deleted=0 AND action<>'NONE'` | 过滤条件未覆盖最左前缀，并发更新时锁范围扩大引发死锁风险 | 确认 `custom_api_id` 索引覆盖并按主键分批更新 |",
      "| 3 | `bpms_id` | 缺少唯一约束 | 补充唯一索引 |"
    ].join("\n");

    const metrics = analyzeTableColumns(firstTableToken(md));
    expect(metrics.colCount).toBe(4);
    expect(metrics.rowCount).toBe(3);
    expect(metrics.columns[0]!.kind).toBe("compact");
    expect(metrics.columns[1]!.kind).toBe("wide");
    expect(metrics.columns[2]!.kind).toBe("wide");
    expect(metrics.columns[3]!.kind).toBe("wide");
    expect(metrics.minTableWidthPx).toBeLessThanOrEqual(768);
    // Percentages sum cleanly to ~100 and prose columns stay well balanced.
    const sum = metrics.columns.reduce((acc, c) => acc + c.widthPercent, 0);
    expect(sum).toBeCloseTo(100, 1);
    expect(metrics.columns[2]!.widthPercent).toBeGreaterThanOrEqual(22);
    expect(metrics.columns[3]!.widthPercent).toBeGreaterThanOrEqual(20);
    expect(metrics.columns[1]!.widthPercent).toBeLessThanOrEqual(42);
  });

  it("preserves readable column minimums on wide 7-column comparison tables", () => {
    const md = [
      "| 能力维度 | 方案 A | 方案 B | 方案 C | 延迟 | 维护成本 | 适用场景与备注 |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      "| 渲染与折行 | AST 估算列宽并智能折行长 SQL | 固定列宽直接截断超长文本 | 依赖横向滚动条不做任何优化 | < 1ms | 低 | 适合对话页与文档预览高频阅读 |",
      "| 宽屏展开 | 页内原地突破正文栏并支持全屏弹窗 | 仅弹出居中模态框查看表格 | 始终强制铺满整行忽略阅读节奏 | 0ms | 低 | 兼顾常规宽屏与工作台分栏场景 |"
    ].join("\n");

    const metrics = analyzeTableColumns(firstTableToken(md));
    expect(metrics.colCount).toBe(7);
    expect(metrics.minTableWidthPx).toBeGreaterThan(768);
    expect(metrics.modalMinTableWidthPx).toBeGreaterThanOrEqual(metrics.minTableWidthPx);
  });

  it("serializes tables cleanly to Markdown and TSV without breaking delimiters", () => {
    const md = [
      "| 名称 | 命令 | 备注 |",
      "| :--- | :--- | ---: |",
      "| 检查 | `npm run typecheck` | 行1<br/>行2 |"
    ].join("\n");
    const table = firstTableToken(md);
    expect(serializeTableToMarkdown(table)).toContain("| 名称 | 命令 | 备注 |");
    const tsv = serializeTableToTsv(table);
    expect(tsv).toBe("名称\t命令\t备注\n检查\tnpm run typecheck\t行1 行2");
  });

  it("renders balanced colgroup and tiered inline-code classes safely via SafeMarkdown", () => {
    const md = [
      "| 字段 | SQL | 风险 |",
      "| --- | --- | --- |",
      "| `bpms_id` | `SELECT id FROM bpms_draft WHERE deleted=0 AND status='OPEN'` | 需建索引 <script>evil()</script> |"
    ].join("\n");
    const html = serializeVNode(SafeMarkdown({ text: md }));
    expect(html).toContain('class="md-table-balanced"');
    expect(html).toContain("<colgroup>");
    expect(html).toContain('<code class="md-inline-code">bpms_id</code>');
    expect(html).toContain('<code class="md-inline-code is-wrappable">SELECT id FROM bpms_draft WHERE deleted=0 AND status=\'OPEN\'</code>');
    expect(html).not.toContain("<script>");
  });
});
